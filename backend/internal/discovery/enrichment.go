package discovery

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// A source link is a candidate, not proof of ownership of a local branch's site.
type WebsiteCandidate struct {
	URL       string `json:"url"`
	Source    string `json:"source"`
	SourceURL string `json:"source_url,omitempty"`
	Scope     string `json:"scope"`
}
type WebsiteAttempt struct {
	Candidate  WebsiteCandidate `json:"candidate"`
	Status     string           `json:"status"`
	Reason     string           `json:"reason"`
	Evidence   []string         `json:"evidence"`
	FinalURL   string           `json:"final_url,omitempty"`
	HTTPStatus int              `json:"http_status,omitempty"`
}

var domainLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
var qid = regexp.MustCompile(`^Q[1-9][0-9]{0,11}$`)

func corporateEmailDomains(value string) []string {
	result := []string{}
	seen := map[string]bool{}
	for _, raw := range strings.FieldsFunc(value, func(r rune) bool { return r == ';' || r == ',' }) {
		address, err := mail.ParseAddress(strings.TrimSpace(raw))
		if err != nil {
			continue
		}
		_, host, ok := strings.Cut(address.Address, "@")
		host = strings.ToLower(host)
		if !ok || len(host) > 253 || !strings.Contains(host, ".") || externalPlatform(host) {
			continue
		}
		public := false
		for _, provider := range []string{"gmail.com", "googlemail.com", "mail.ru", "bk.ru", "list.ru", "inbox.ru", "internet.ru", "yandex.ru", "yandex.kz", "ya.ru", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "rambler.ru", "mail.kz", "email.com", "duck.com", "fastmail.com", "gmx.com", "gmx.de"} {
			if host == provider || strings.HasSuffix(host, "."+provider) {
				public = true
				break
			}
		}
		if public {
			continue
		}
		labels := strings.Split(host, ".")
		valid := true
		for _, label := range labels {
			if !domainLabel.MatchString(label) {
				valid = false
			}
		}
		if !valid || seen[host] {
			continue
		}
		if _, err := validTarget("https://" + host); err != nil {
			continue
		}
		seen[host] = true
		result = append(result, host)
		if len(result) == 3 {
			break
		}
	}
	return result
}

type Wikidata struct {
	Client      *http.Client
	cache       map[string][]string
	searchCache map[string][]WebsiteCandidate
}

func NewWikidata() *Wikidata {
	return &Wikidata{
		Client:      &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return fmt.Errorf("Wikidata redirects disabled") }},
		cache:       map[string][]string{},
		searchCache: map[string][]WebsiteCandidate{},
	}
}
func (w *Wikidata) websites(ctx context.Context, id string) ([]string, error) {
	if !qid.MatchString(id) {
		return nil, fmt.Errorf("invalid Wikidata ID")
	}
	if links, ok := w.cache[id]; ok {
		return links, nil
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://www.wikidata.org/wiki/Special:EntityData/"+id+".json", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "FirstOrder-CompanyDiscovery/1.0 (+https://e1.iq-home.kz)")
	req.Header.Set("Accept", "application/json")
	response, err := w.Client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Wikidata unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, fmt.Errorf("Wikidata HTTP %d", response.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, (2<<20)+1))
	if err != nil || len(raw) > 2<<20 {
		return nil, fmt.Errorf("Wikidata response exceeds limit")
	}
	return w.decode(id, raw)
}

type websiteClaim struct {
	Rank       string                     `json:"rank"`
	Qualifiers map[string]json.RawMessage `json:"qualifiers"`
	MainSnak   struct {
		SnakType  string `json:"snaktype"`
		DataValue struct {
			Value string `json:"value"`
		} `json:"datavalue"`
	} `json:"mainsnak"`
}

func (w *Wikidata) decode(id string, raw []byte) ([]string, error) {
	var data struct {
		Entities map[string]struct {
			ID     string                     `json:"id"`
			Claims map[string]json.RawMessage `json:"claims"`
		} `json:"entities"`
	}
	if json.Unmarshal(raw, &data) != nil || data.Entities[id].ID != id {
		return nil, fmt.Errorf("invalid Wikidata entity")
	}
	var claims []websiteClaim
	if rawClaims := data.Entities[id].Claims["P856"]; len(rawClaims) > 0 {
		if json.Unmarshal(rawClaims, &claims) != nil {
			return nil, fmt.Errorf("invalid Wikidata website claims")
		}
	}
	preferred := false
	usable := func(claim websiteClaim) bool {
		return (claim.Rank == "normal" || claim.Rank == "preferred") && claim.MainSnak.SnakType == "value" && len(claim.Qualifiers["P582"]) == 0
	}
	for _, claim := range claims {
		if usable(claim) && claim.Rank == "preferred" {
			preferred = true
		}
	}
	links := []string{}
	seen := map[string]bool{}
	for _, claim := range claims {
		if !usable(claim) || (preferred && claim.Rank != "preferred") {
			continue
		}
		link := claim.MainSnak.DataValue.Value
		u, err := validTarget(link)
		if err != nil || externalPlatform(u.Hostname()) || seen[link] {
			continue
		}
		seen[link] = true
		links = append(links, link)
	}
	sort.Strings(links)
	if len(links) > 3 {
		links = links[:3]
	}
	if w.cache == nil {
		w.cache = map[string][]string{}
	}
	w.cache[id] = links
	return links, nil
}

func Enrich(ctx context.Context, company *Candidate, w *Wikidata) {
	company.WebsiteCandidates = nil
	company.DiscoveryWarnings = nil
	seen := map[string]bool{}
	add := func(link, source, sourceURL, scope string) {
		link = strings.TrimSpace(link)
		if link == "" {
			return
		}
		if !strings.Contains(link, "://") {
			link = "https://" + link
		}
		u, err := validTarget(link)
		if err != nil || externalPlatform(u.Hostname()) {
			return
		}
		key := strings.TrimSuffix(link, "/") + "|" + source + "|" + sourceURL + "|" + scope
		if seen[key] {
			return
		}
		seen[key] = true
		company.WebsiteCandidates = append(company.WebsiteCandidates, WebsiteCandidate{link, source, sourceURL, scope})
	}
	for _, link := range strings.Split(company.WebsiteURL, ";") {
		add(link, "osm", company.SourceURL, "company")
	}
	for _, host := range corporateEmailDomains(company.Email) {
		add("https://"+host, "email_domain", company.SourceURL, "inferred")
	}
	if w == nil {
		return
	}
	for _, entry := range []struct{ Tag, Scope string }{{"wikidata", "company"}, {"brand:wikidata", "brand"}, {"operator:wikidata", "operator"}} {
		id := strings.TrimSpace(company.Tags[entry.Tag])
		if id == "" {
			continue
		}
		links, err := w.websites(ctx, id)
		if err != nil {
			company.DiscoveryWarnings = append(company.DiscoveryWarnings, entry.Tag+":lookup_unavailable")
			continue
		}
		for _, link := range links {
			add(link, "wikidata", "https://www.wikidata.org/wiki/"+id, entry.Scope)
		}
	}
}

func (c *Checker) Discover(ctx context.Context, company Candidate) WebsiteCheck {
	if len(company.WebsiteCandidates) == 0 && strings.TrimSpace(company.WebsiteURL) != "" {
		return c.Check(ctx, company)
	}
	initial := WebsiteCheck{Status: "needs_review", Reason: "no_website_candidates", CheckedAt: time.Now().UTC(), Evidence: []string{}}
	attempts := []WebsiteAttempt{}
	seen := map[string]WebsiteCheck{}
	for _, candidate := range company.WebsiteCandidates {
		if ctx.Err() != nil {
			initial.Reason = "check_canceled"
			break
		}
		key := strings.TrimSuffix(candidate.URL, "/")
		check, ok := seen[key]
		if !ok {
			proposed := company
			proposed.WebsiteURL = candidate.URL
			check = c.Check(ctx, proposed)
			seen[key] = check
		}
		attempts = append(attempts, WebsiteAttempt{candidate, check.Status, check.Reason, check.Evidence, check.FinalURL, check.HTTPStatus})
		if len(attempts) == 1 {
			initial = check
		}
		if check.Status == "found" {
			check.Attempts = attempts
			check.CandidateSource = candidate.Source
			check.CandidateScope = candidate.Scope
			return check
		}
	}
	initial.Attempts = attempts
	return initial
}

var companyPrefixes = []string{
	"тоо ", "ип ", "ао ", "ооо ", "оао ", "зао ", "пао ", "кск ", "оси ",
	"шоурум ", "сервисный центр ", "охранное агентство ", "компания ",
	"торговый дом ", "сеть ", "магазин ", "салон ", "студия ", "агентство ",
	"газета ", "клиника ", "центр ",
}

var companySuffixes = []string{
	" газеті", " газета", " тоо", " ип", " ао", " ооо", " ltd", " llc", " inc", " kz",
}

var genericCompanyNames = map[string]bool{
	"мастерская": true, "магазин": true, "кафе": true, "ресторан": true,
	"аптека": true, "ателье": true, "салон": true, "студия": true,
	"офис": true, "центр": true, "сервис": true, "рынок": true,
	"дом": true, "клуб": true, "школа": true, "клиника": true,
	"пекарня": true, "продукты": true, "цветы": true, "автомойка": true,
	"сто": true, "химчистка": true, "парикмахерская": true, "нотариус": true,
	"ломбард": true, "стоматология": true, "отан": true,
}

func cleanCompanyName(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, `"'«»„“`)
	lower := strings.ToLower(s)
	for _, prefix := range companyPrefixes {
		if strings.HasPrefix(lower, prefix) {
			s = strings.TrimSpace(s[len(prefix):])
			lower = strings.ToLower(s)
		}
	}
	for _, suffix := range companySuffixes {
		if strings.HasSuffix(lower, suffix) {
			s = strings.TrimSpace(s[:len(s)-len(suffix)])
			lower = strings.ToLower(s)
		}
	}
	return strings.Trim(strings.TrimSpace(s), `"'«»„“`)
}

func isGenericCompanyName(raw string) bool {
	norm := normalize(raw)
	if len([]rune(norm)) < 3 {
		return true
	}
	if genericCompanyNames[norm] {
		return true
	}
	for _, genericPrefix := range []string{"компания по ", "мастерская по ", "ремонт ", "услуги по "} {
		if strings.HasPrefix(norm, genericPrefix) {
			return true
		}
	}
	return false
}

var businessDescHints = []string{
	"company", "brand", "business", "enterprise", "corporation", "firm",
	"bank", "banking", "financial", "restaurant", "fast food", "chain",
	"retail", "store", "shop", "supermarket", "manufacturer", "agency",
	"newspaper", "media", "cinema", "theater", "theatre", "consulting",
	"logistics", "carrier", "delivery", "telecom", "telecommunications",
	"airline", "hotel", "pharmacy", "cosmetics", "furniture", "electronics",
	"automotive", "construction", "real estate", "holding", "conglomerate",
	"confectionery", "food", "beverage", "clothing", "fashion", "energy",
	"компания", "бренд", "предприятие", "корпорация", "фирма", "банк",
	"сеть", "ресторан", "магазин", "производитель", "агентство", "газета",
	"кинотеатр", "консалтинг", "логистик", "перевозк", "косметик", "мебел",
	"электроник", "торгов", "издани", "телекоммуник", "строительн",
	"холдинг", "кондитерск", "одежд", "энергет",
}

func looksLikeBusinessDescription(desc string) bool {
	d := strings.ToLower(desc)
	for _, hint := range businessDescHints {
		if strings.Contains(d, hint) {
			return true
		}
	}
	return false
}

var cyrillicTranslit = map[rune]string{
	'а': "a", 'ә': "a", 'б': "b", 'в': "v", 'г': "g", 'ғ': "g", 'д': "d",
	'е': "e", 'ё': "e", 'ж': "zh", 'з': "z", 'и': "i", 'й': "y", 'к': "k",
	'қ': "k", 'л': "l", 'м': "m", 'н': "n", 'ң': "n", 'о': "o", 'ө': "o",
	'п': "p", 'р': "r", 'с': "s", 'т': "t", 'у': "u", 'ұ': "u", 'ү': "u",
	'ф': "f", 'х': "h", 'һ': "h", 'ц': "ts", 'ч': "ch", 'ш': "sh", 'щ': "shch",
	'ъ': "", 'ы': "y", 'і': "i", 'ь': "", 'э': "e", 'ю': "yu", 'я': "ya",
}

func transliterateSlug(raw string) []string {
	cleaned := cleanCompanyName(raw)
	if isGenericCompanyName(cleaned) {
		return nil
	}
	words := strings.Fields(normalize(cleaned))
	if len(words) == 0 || len(words) > 3 {
		return nil
	}
	latinWords := make([]string, 0, len(words))
	for _, word := range words {
		var b strings.Builder
		for _, r := range word {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
				b.WriteRune(r)
			} else if repl, ok := cyrillicTranslit[r]; ok {
				b.WriteString(repl)
			}
		}
		if b.Len() > 0 {
			latinWords = append(latinWords, b.String())
		}
	}
	if len(latinWords) == 0 {
		return nil
	}
	joined := strings.Join(latinWords, "")
	if len(joined) < 4 || len(joined) > 28 {
		return nil
	}
	out := []string{}
	seen := map[string]bool{}
	addSlug := func(slug string) {
		if domainLabel.MatchString(slug) && !seen[slug] {
			seen[slug] = true
			out = append(out, slug)
		}
	}
	addSlug(joined)
	if len(latinWords) == 2 {
		addSlug(strings.Join(latinWords, "-"))
	}
	return out
}

var embeddedDomain = regexp.MustCompile(`(?i)\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:kz|com|ru|org|net))\b`)

func inferredDomains(name string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, match := range embeddedDomain.FindAllStringSubmatch(name, 2) {
		host := strings.ToLower(match[1])
		if !seen[host] {
			seen[host] = true
			out = append(out, "https://"+host)
		}
	}
	slugs := transliterateSlug(name)
	for _, slug := range slugs {
		link := "https://" + slug + ".kz"
		if !seen[slug+".kz"] {
			seen[slug+".kz"] = true
			out = append(out, link)
		}
		if len(out) >= 3 {
			break
		}
	}
	return out
}

func (w *Wikidata) claimWebsites(ctx context.Context, id string) ([]string, error) {
	if !qid.MatchString(id) {
		return nil, fmt.Errorf("invalid Wikidata ID")
	}
	if links, ok := w.cache[id]; ok {
		return links, nil
	}
	query := url.Values{
		"action":   {"wbgetclaims"},
		"entity":   {id},
		"property": {"P856"},
		"format":   {"json"},
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://www.wikidata.org/w/api.php?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "FirstOrder-CompanyDiscovery/1.0 (+https://e1.iq-home.kz)")
	req.Header.Set("Accept", "application/json")
	response, err := w.Client.Do(req)
	if err != nil {
		return w.websites(ctx, id)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return w.websites(ctx, id)
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, (256<<10)+1))
	if err != nil || len(raw) > 256<<10 {
		return w.websites(ctx, id)
	}
	var payload struct {
		Claims map[string]json.RawMessage `json:"claims"`
	}
	if json.Unmarshal(raw, &payload) != nil || payload.Claims == nil {
		return w.websites(ctx, id)
	}
	wrapped, _ := json.Marshal(map[string]any{
		"entities": map[string]any{
			id: map[string]any{
				"id":     id,
				"claims": payload.Claims,
			},
		},
	})
	return w.decode(id, wrapped)
}

func (w *Wikidata) SearchWebsites(ctx context.Context, rawName string) ([]WebsiteCandidate, error) {
	cleaned := cleanCompanyName(rawName)
	if isGenericCompanyName(cleaned) {
		return nil, nil
	}
	cacheKey := normalize(cleaned)
	if w.searchCache == nil {
		w.searchCache = map[string][]WebsiteCandidate{}
	}
	if cached, ok := w.searchCache[cacheKey]; ok {
		return cached, nil
	}
	langs := []string{"ru", "en"}
	seenIDs := map[string]bool{}
	candidates := []WebsiteCandidate{}
	seenURL := map[string]bool{}
	for _, lang := range langs {
		query := url.Values{
			"action":   {"wbsearchentities"},
			"search":   {cleaned},
			"language": {lang},
			"limit":    {"5"},
			"format":   {"json"},
		}
		req, err := http.NewRequestWithContext(ctx, "GET", "https://www.wikidata.org/w/api.php?"+query.Encode(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "FirstOrder-CompanyDiscovery/1.0 (+https://e1.iq-home.kz)")
		req.Header.Set("Accept", "application/json")
		resp, err := w.Client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("Wikidata search unavailable")
		}
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, (512<<10)+1))
		resp.Body.Close()
		if resp.StatusCode != 200 || readErr != nil || len(raw) > 512<<10 {
			return nil, fmt.Errorf("Wikidata search HTTP %d", resp.StatusCode)
		}
		var payload struct {
			Search []struct {
				ID          string `json:"id"`
				Label       string `json:"label"`
				Description string `json:"description"`
				Match       struct {
					Text string `json:"text"`
				} `json:"match"`
			} `json:"search"`
		}
		if json.Unmarshal(raw, &payload) != nil {
			return nil, fmt.Errorf("invalid Wikidata search response")
		}
		for _, hit := range payload.Search {
			if !qid.MatchString(hit.ID) || seenIDs[hit.ID] {
				continue
			}
			labelNorm := normalize(hit.Label)
			matchNorm := normalize(hit.Match.Text)
			exact := labelNorm == cacheKey || matchNorm == cacheKey ||
				strings.HasPrefix(labelNorm, cacheKey+" ") ||
				strings.HasPrefix(matchNorm, cacheKey+" ")
			if !exact || !looksLikeBusinessDescription(hit.Description) {
				continue
			}
			seenIDs[hit.ID] = true
			links, err := w.claimWebsites(ctx, hit.ID)
			if err != nil {
				continue
			}
			for _, link := range links {
				if seenURL[link] {
					continue
				}
				seenURL[link] = true
				candidates = append(candidates, WebsiteCandidate{
					URL:       link,
					Source:    "wikidata",
					SourceURL: "https://www.wikidata.org/wiki/" + hit.ID,
					Scope:     "search",
				})
				if len(candidates) >= 3 {
					break
				}
			}
			if len(candidates) >= 3 {
				break
			}
		}
		if len(candidates) > 0 {
			break
		}
	}
	w.searchCache[cacheKey] = candidates
	return candidates, nil
}

// EnrichAuto adds explicit OSM links, corporate email domains (with www fallback),
// Wikidata tags, automatic Wikidata brand search, and bounded .kz domain candidates.
func EnrichAuto(ctx context.Context, company *Candidate, w *Wikidata) {
	Enrich(ctx, company, w)
	seen := map[string]bool{}
	for _, existing := range company.WebsiteCandidates {
		seen[strings.TrimSuffix(strings.ToLower(existing.URL), "/")] = true
	}
	add := func(link, source, sourceURL, scope string) {
		link = strings.TrimSpace(link)
		if link == "" {
			return
		}
		if !strings.Contains(link, "://") {
			link = "https://" + link
		}
		u, err := validTarget(link)
		if err != nil || externalPlatform(u.Hostname()) {
			return
		}
		key := strings.TrimSuffix(strings.ToLower(link), "/")
		if seen[key] {
			return
		}
		seen[key] = true
		company.WebsiteCandidates = append(company.WebsiteCandidates, WebsiteCandidate{
			URL:       link,
			Source:    source,
			SourceURL: sourceURL,
			Scope:     scope,
		})
	}
	// Add www. fallbacks for corporate email domains and explicit OSM URLs.
	for _, host := range corporateEmailDomains(company.Email) {
		if !strings.HasPrefix(host, "www.") {
			add("https://www."+host, "email_domain", company.SourceURL, "inferred")
		}
	}
	if w != nil {
		hasWikidata := false
		for _, c := range company.WebsiteCandidates {
			if c.Source == "wikidata" {
				hasWikidata = true
				break
			}
		}
		if !hasWikidata {
			hits, err := w.SearchWebsites(ctx, company.Name)
			if err != nil {
				company.DiscoveryWarnings = append(company.DiscoveryWarnings, "wikidata_search:lookup_unavailable")
			} else {
				for _, hit := range hits {
					add(hit.URL, hit.Source, hit.SourceURL, hit.Scope)
				}
			}
		}
	}
	for _, link := range inferredDomains(company.Name) {
		add(link, "domain_guess", company.SourceURL, "inferred")
	}
}

// DiscoverAuto evaluates all enriched candidates and assigns an automatic verdict:
// "found" when a live official website is confirmed, "not_found" when all automated
// checks completed cleanly with no official website, or "needs_review" only on errors.
func (c *Checker) DiscoverAuto(ctx context.Context, company Candidate) WebsiteCheck {
	result := WebsiteCheck{
		Status:          "not_found",
		Reason:          "no_official_website_found",
		CheckedAt:       time.Now().UTC(),
		Evidence:        []string{},
		SearchPerformed: true,
	}
	onlySocial := false
	if raw := strings.TrimSpace(strings.Split(company.WebsiteURL, ";")[0]); raw != "" {
		target := raw
		if !strings.Contains(target, "://") {
			target = "https://" + target
		}
		if u, err := validTarget(target); err == nil && externalPlatform(u.Hostname()) {
			onlySocial = true
		}
	}
	attempts := []WebsiteAttempt{}
	seen := map[string]WebsiteCheck{}
	for _, candidate := range company.WebsiteCandidates {
		if ctx.Err() != nil {
			result.Status = "needs_review"
			result.Reason = "check_canceled"
			result.Attempts = attempts
			return result
		}
		key := strings.TrimSuffix(strings.ToLower(candidate.URL), "/") + "|" + candidate.Source
		check, ok := seen[key]
		if !ok {
			proposed := company
			proposed.WebsiteURL = candidate.URL
			check = c.checkWithMode(ctx, proposed, candidate.Source, true)
			// If HTTPS failed on an explicit OSM or corporate email domain, try HTTP fallback.
			if check.Status != "found" && check.Reason == "website_unreachable" &&
				(candidate.Source == "osm" || candidate.Source == "email_domain") &&
				strings.HasPrefix(strings.ToLower(candidate.URL), "https://") {
				proposed.WebsiteURL = "http://" + candidate.URL[len("https://"):]
				fallback := c.checkWithMode(ctx, proposed, candidate.Source, true)
				if fallback.Status == "found" || fallback.HTTPStatus > 0 {
					check = fallback
				}
			}
			seen[key] = check
		}
		attempts = append(attempts, WebsiteAttempt{candidate, check.Status, check.Reason, check.Evidence, check.FinalURL, check.HTTPStatus})
		if check.Status == "found" {
			check.SearchPerformed = true
			check.Attempts = attempts
			check.CandidateSource = candidate.Source
			check.CandidateScope = candidate.Scope
			return check
		}
	}
	result.Attempts = attempts
	if onlySocial {
		result.Reason = "only_social_or_directory_link"
	}
	if len(company.DiscoveryWarnings) > 0 {
		result.Status = "needs_review"
		result.Reason = "automated_lookup_incomplete"
	}
	return result
}

// CheckAuto runs full automated enrichment and website verification for a candidate.
func CheckAuto(ctx context.Context, c Candidate, checker *Checker, wikidata *Wikidata) Candidate {
	c.WebsiteCandidates = nil
	c.DiscoveryWarnings = nil
	EnrichAuto(ctx, &c, wikidata)
	c.Check = checker.DiscoverAuto(ctx, c)
	return c
}
