# Custom domains

People who manage a public artifact (open to anyone with the link) can give it a domain of its own, such as `docs.example.com`. The domain serves the artifact's latest version at its root, as a site of its own. Private artifacts stay on the content domain, where access is checked.

## Turning it on

| Variable | Description |
| --- | --- |
| `CUSTOM_DOMAINS` | `true` turns the feature on. |
| `CUSTOM_DOMAIN_TARGET` | The host name people point their domains at with a CNAME record (for an apex domain, its A/AAAA records). On Vercel: `cname.vercel-dns.com`. |
| `VERCEL_DOMAINS_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` | Vercel only: a token that can manage the project's domains, the project's ID, and its team's ID when the project belongs to a team. With them, connecting a domain adds it to the project, and Vercel issues its certificate. |

## Connecting a domain

1. Open the artifact's details, and under **Custom domain** enter the domain.
2. Create the two DNS records shown: a CNAME from the domain to `CUSTOM_DOMAIN_TARGET`, and a TXT record `_artifact-center.<domain>` that proves you control it.
3. Click **Check DNS**. When both records are right, the domain becomes active. Certificates can take a minute or two.

Making the artifact private, deleting it, or disconnecting the domain stops it within a minute.

- **Claims:** anyone who manages a public artifact can claim a domain, but a claim serves nothing until its DNS records check out. Several artifacts can claim the same domain; the one whose records check out wins, and the others are removed. Claims that never check out are removed after a week.
- **Re-checks:** active domains are checked again once a day. A failed check is shown in the artifact's details; after two failed checks in a row the domain stops being served.
- **Administrators** can remove a domain and every claim on it with `DELETE /api/v1/admin/domains/<domain>`.
- **On Vercel**, a domain that Vercel cannot verify, or that another project uses, stays waiting, with Vercel's reason shown.

## Certificates with Docker

Your reverse proxy issues certificates on demand, and asks Artifact Center which domains are allowed. With [Caddy](https://caddyserver.com):

```caddyfile
{
	on_demand_tls {
		ask http://artifact-center:8787/api/v1/domains/allowed
	}
}

# The platform and the content domain, as in the Docker guide, then:
https:// {
	tls {
		on_demand
	}
	reverse_proxy artifact-center:8787
}
```

`/api/v1/domains/allowed?domain=<domain>` answers 200 only for active domains, so nobody can make the proxy request certificates for other names.
