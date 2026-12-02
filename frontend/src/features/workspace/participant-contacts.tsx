'use client';
import { useResource, safeHref } from '@/lib/api/resources';
import { ResourceState } from '@/components/ui/primitives';

export interface OrderParticipants {
  order_id: string;
  status: string;
  company: { id: string; name: string; email: string | null; phone: string | null };
  customer: { user_id: string; name: string; email: string | null };
  contractor: { user_id: string; name: string; email: string | null; github_url: string | null };
}
/** Mount only for an eligible order inside the authenticated account shell. */
export function ParticipantContacts({
  orderId,
  side,
}: {
  orderId: string;
  side: 'customer' | 'contractor';
}) {
  const resource = useResource<OrderParticipants | null>(
    `/v1/orders/${encodeURIComponent(orderId)}/participants`,
    null,
  );
  const data = resource.data;
  if (!data) return <ResourceState error={resource.error} reload={resource.reload} />;
  const person = data[side];
  return (
    <>
      <p>{person.name}</p>
      <p>
        {person.email ? <a href={`mailto:${person.email}`}>{person.email}</a> : 'Email не указан'}
      </p>
      {side === 'customer' && (
        <p>
          {data.company.name}
          {data.company.email && (
            <>
              {' '}
              · <a href={`mailto:${data.company.email}`}>{data.company.email}</a>
            </>
          )}
        </p>
      )}
      {side === 'contractor' && safeHref(data.contractor.github_url || '') && (
        <a
          className="text-link"
          href={safeHref(data.contractor.github_url || '')}
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub ↗
        </a>
      )}
    </>
  );
}
