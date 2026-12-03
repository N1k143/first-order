// Operator-run automated website verification for existing catalog companies and pending candidates.
// Companies with a confirmed website are automatically hidden/rejected; verified site-less companies
// are marked not_found so moderators do not have to check every company manually.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"ingeneriya/backend/internal/discovery"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

type companyRow struct {
	ID            string
	Name          string
	City          string
	Address       string
	Phone         string
	Email         string
	WebsiteURL    string
	WebsiteStatus string
	SourceURL     string
	Visibility    string
}

type candidateRow struct {
	ID      string
	Payload discovery.Candidate
}

func run() error {
	apply := flag.Bool("apply", false, "Persist automated website check verdicts to DATABASE_URL")
	skipCompanies := flag.Bool("skip-companies", false, "Skip existing catalog.companies")
	skipCandidates := flag.Bool("skip-candidates", false, "Skip pending importer.company_candidates")
	flag.Parse()

	if os.Getenv("DATABASE_URL") == "" {
		return fmt.Errorf("DATABASE_URL is required")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()

	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return fmt.Errorf("database connection failed: %w", err)
	}
	defer pool.Close()

	checker := discovery.NewChecker()
	defer checker.Client.CloseIdleConnections()
	wikidata := discovery.NewWikidata()
	defer wikidata.Client.CloseIdleConnections()

	stats := map[string]int{}

	if !*skipCompanies {
		rows, err := pool.Query(ctx, `SELECT id::text,name,city,coalesce(address,''),coalesce(phone,''),coalesce(email,''),coalesce(website_url,''),website_status,coalesce(source_url,''),visibility FROM catalog.companies WHERE visibility='published' ORDER BY name,id`)
		if err != nil {
			return fmt.Errorf("query companies: %w", err)
		}
		var list []companyRow
		for rows.Next() {
			var r companyRow
			if err := rows.Scan(&r.ID, &r.Name, &r.City, &r.Address, &r.Phone, &r.Email, &r.WebsiteURL, &r.WebsiteStatus, &r.SourceURL, &r.Visibility); err != nil {
				rows.Close()
				return err
			}
			list = append(list, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		for i, r := range list {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			var status, finalURL, reason string
			if r.WebsiteStatus == "found" && strings.TrimSpace(r.WebsiteURL) != "" {
				status = "found"
				finalURL = r.WebsiteURL
				reason = "already_confirmed_website"
			} else {
				cand := discovery.Candidate{
					Name:       r.Name,
					City:       r.City,
					Address:    r.Address,
					Phone:      r.Phone,
					Email:      r.Email,
					WebsiteURL: r.WebsiteURL,
					SourceURL:  r.SourceURL,
				}
				checked := discovery.CheckAuto(ctx, cand, checker, wikidata)
				status = checked.Check.Status
				finalURL = checked.Check.FinalURL
				if finalURL == "" {
					finalURL = checked.WebsiteURL
				}
				reason = checked.Check.Reason
			}
			stats["company_"+status]++
			fmt.Fprintf(os.Stderr, "[company %d/%d] %s -> %s (%s %s)\n", i+1, len(list), r.Name, status, reason, finalURL)
			if *apply {
				tx, err := pool.Begin(ctx)
				if err != nil {
					return err
				}
				if status == "found" {
					var urlVal *string
					if strings.TrimSpace(finalURL) != "" {
						v := strings.TrimSpace(finalURL)
						urlVal = &v
					}
					if _, err := tx.Exec(ctx, `UPDATE catalog.companies SET website_status='found',website_url=COALESCE($2,website_url),website_checked_at=now(),visibility='hidden' WHERE id=$1`, r.ID, urlVal); err != nil {
						_ = tx.Rollback(context.Background())
						return err
					}
					auditReason := "Автоматическая проверка сайта: найден официальный сайт"
					if finalURL != "" {
						auditReason += " (" + finalURL + ")"
					}
					if _, err := tx.Exec(ctx, `INSERT INTO catalog.moderation_actions(moderator_id,actor_type,company_id,action,reason) VALUES(NULL,'operator',$1,'hide',$2)`, r.ID, auditReason); err != nil {
						_ = tx.Rollback(context.Background())
						return err
					}
					stats["companies_hidden"]++
				} else if status == "not_found" {
					if _, err := tx.Exec(ctx, `UPDATE catalog.companies SET website_status='not_found',website_url=NULL,website_checked_at=now() WHERE id=$1`, r.ID); err != nil {
						_ = tx.Rollback(context.Background())
						return err
					}
					stats["companies_marked_not_found"]++
				}
				if err := tx.Commit(ctx); err != nil {
					return err
				}
			}
		}
	}

	if !*skipCandidates {
		rows, err := pool.Query(ctx, `SELECT id::text,payload FROM importer.company_candidates WHERE review_status='pending' AND draft='{}'::jsonb ORDER BY collected_at DESC,id`)
		if err != nil {
			return fmt.Errorf("query candidates: %w", err)
		}
		var list []candidateRow
		for rows.Next() {
			var r candidateRow
			var raw []byte
			if err := rows.Scan(&r.ID, &raw); err != nil {
				rows.Close()
				return err
			}
			if json.Unmarshal(raw, &r.Payload) == nil {
				list = append(list, r)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		for i, r := range list {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			checked := discovery.CheckAuto(ctx, r.Payload, checker, wikidata)
			stats["candidate_"+checked.Check.Status]++
			fmt.Fprintf(os.Stderr, "[candidate %d/%d] %s -> %s (%s %s)\n", i+1, len(list), checked.Name, checked.Check.Status, checked.Check.Reason, checked.Check.FinalURL)
			if *apply {
				raw, err := json.Marshal(checked)
				if err != nil {
					return err
				}
				if checked.Check.Status == "found" {
					note := "Автоматически отброшено: найден официальный сайт"
					if checked.Check.FinalURL != "" {
						note += " (" + checked.Check.FinalURL + ")"
					}
					if _, err := pool.Exec(ctx, `UPDATE importer.company_candidates SET payload=$2,review_status='rejected',reviewed_at=now(),reviewed_by=NULL,review_note=$3,collected_at=now() WHERE id=$1 AND review_status='pending' AND draft='{}'::jsonb`, r.ID, raw, note); err != nil {
						return err
					}
					stats["candidates_rejected"]++
				} else {
					if _, err := pool.Exec(ctx, `UPDATE importer.company_candidates SET payload=$2,collected_at=now() WHERE id=$1 AND review_status='pending' AND draft='{}'::jsonb`, r.ID, raw); err != nil {
						return err
					}
					stats["candidates_updated"]++
				}
			}
		}
	}

	out, _ := json.MarshalIndent(map[string]any{"applied": *apply, "stats": stats}, "", "  ")
	fmt.Println(string(out))
	return nil
}
