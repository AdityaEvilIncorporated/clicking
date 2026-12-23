# Hosting design: Mumbai database server and Cloudflare

Status: **server created, nothing installed or tested** (2026-12-24). T-063 proves it with made-up data before anything real is stored. It replaces the Supabase plan in D-024 only once that test passes.

## The shape

```mermaid
flowchart LR
  browser[Browser] --> worker[Cloudflare Worker<br/>API]
  worker --> hd[Hyperdrive<br/>caching off]
  hd --> vpc[Workers VPC service]
  vpc --> tunnel[Cloudflare Tunnel]
  subgraph mumbai[Google Cloud asia-south1]
    tunnel --> cfd[cloudflared]
    cfd --> pg[(Postgres 16<br/>control + patient)]
    pg --> dump[Encrypted dump, every 6 hours]
    dump --> bb[(Backups bucket)]
    fb[(Files bucket)]
  end
  worker --> fb
```

The database has no open port on the internet. `cloudflared` on the server makes an outgoing connection to Cloudflare, and Cloudflare sends database traffic back through it. This is Cloudflare's [recommended way to reach a private database](https://developers.cloudflare.com/hyperdrive/configuration/connect-to-private-database-vpc/). It is in beta, on Free and Paid plans.

## Server

| Setting | Value |
|---|---|
| Project, region, zone | `soma-518619`, `asia-south1`, `asia-south1-a` |
| Name | `soma-db` |
| Size | `e2-micro` (the size we can afford after February). Test here first. Move up only if a test fails |
| Image | Ubuntu 24.04 LTS minimal. It ships Postgres 16 with automatic security updates |
| Disk | 20 GB balanced, deletion protection on, "delete with server" off |
| Protection | Shielded VM (secure boot, vTPM, integrity monitoring), OS Login on, project SSH keys blocked |
| Memory | 2 GB swap file; Postgres `shared_buffers` 192 MB, `max_connections` 50 |
| Service account | `soma-db-vm` |

## Network

| Setting | Value |
|---|---|
| Network | New custom network `soma-vpc`. Delete nothing; do not use `default` |
| Subnet | `soma-db-subnet`, `10.10.0.0/24`, dual-stack with external IPv6, Private Google Access on |
| Server addresses | Internal IPv4 and external IPv6. **No external IPv4** |
| Firewall, incoming | One allow rule: TCP 22 from `35.235.240.0/20` (Google's sign-in proxy, IAP). Everything else is refused by default, IPv6 included |
| Firewall, outgoing | Default (allowed). The tunnel needs port 7844, TCP and UDP |
| Admin access | `gcloud compute ssh soma-db --tunnel-through-iap`, owner's Google account only |

Why IPv6: it is [free](https://cloud.google.com/vpc/network-pricing?hl=en), while an IPv4 address costs $0.005 an hour, about ₹330 a month. The Ubuntu, Cloudflare tunnel and Google Storage addresses all answer on IPv6 (checked 2026-12-24). `cloudflared` must run with `--edge-ip-version 6`. If Google refuses a server with IPv6 and no IPv4, or the tunnel is unreliable, add an IPv4 address: the firewall stays the same.

## Postgres and the tunnel

- Postgres listens on `127.0.0.1` only, with TLS on and password sign-in by SCRAM. The certificate comes from a small private authority made on the server; its public certificate is uploaded to Cloudflare so the connection uses `verify_full`.
- Two databases on one Postgres: `soma_control` and `soma_patient`. Each app role may connect only to the database it needs.
- One Workers VPC service (type TCP, protocol PostgreSQL) through the tunnel `soma-db`.
- Four Hyperdrive configurations, all with **caching disabled** (patient rows must never be cached, and row security depends on who is asking) and 5 to 8 connections each:

| Binding | Role | Database |
|---|---|---|
| `HD_CONTROL` | `clinic_app` | control |
| `HD_PATIENT` | `clinic_app` | patient |
| `HD_AUTH` | `clinic_auth` | control |
| `HD_SWEEPER` | `clinic_storage_sweeper` | patient |

Our code sets the user and clinic inside each transaction, which works with Hyperdrive because it [holds one connection per transaction](https://developers.cloudflare.com/hyperdrive/). The migration owner role never gets a Hyperdrive configuration.

## Buckets and service accounts

| Account | Used by | Access | Key |
|---|---|---|---|
| `soma-db-vm` | The server, for backups | Create objects in the backups bucket only. It cannot read, change or delete them | None: attached to the server |
| `soma-files-api` | The API Worker | Read, write and delete objects in the files bucket, and read that bucket's settings | One key, a Worker secret entered by the owner. Cloudflare has no keyless option for this yet that we have tested |
| `soma-backup-check` | GitHub, monthly check | Read objects in the backups bucket | None: GitHub signs in through workload identity federation, limited to this repository's `main` branch |

- **Files bucket** `soma-518619-files`: soft delete off, versioning off, uniform access, public access prevented. Lifecycle: delete anything under `scribe-audio/` after 1 day, as a last resort behind the five-minute cleanup. The deploy refuses to continue if soft delete or versioning is on.
- **Backups bucket** `soma-518619-backups`: uniform access, public access prevented, soft delete 7 days. Lifecycle: delete after 30 days. Secret name: `BACKUP_GCS_BUCKET`.
- Backups run **on the server** by a timer, not from GitHub, so the database needs no route from GitHub and no backup key exists. Each dump is encrypted with the owner's public GPG key before upload.

## What exists (reported by the setup thread, 2026-12-24)

- `soma-db` runs with internal address `10.10.0.2` and external IPv6, without an external IPv4, on `soma-vpc` with the single sign-in rule. Google's form shows $9.74 a month before tax, about ₹900. Default disk snapshots and the Ops Agent are off.
- Not tested: login, outgoing IPv6, the tunnel, GitHub's sign-in.
- "Block project-wide SSH keys" did not save. The setup script sets `block-project-ssh-keys=true` and checks it.
- The server has the `cloud-platform` scope, because the default scope makes storage read-only. What it may do is limited by its one role: create objects in the backups bucket.
- `soma-files-api` has Storage Object User and Storage Legacy Bucket Reader on the files bucket, and no key yet.
- GitHub provider: `projects/594874279420/locations/global/workloadIdentityPools/github-actions/providers/clicking-repo`. It accepts this repository on `main` only. Scheduled workflows run from the default branch, `dev`, so T-064 needs one more rule: that exact workflow file on `dev`, not the whole branch.
- Login and GitHub's sign-in need the Google APIs `iap.googleapis.com` and `iamcredentials.googleapis.com` turned on. Both are off; the setup thread asks the owner to turn them on.

## Limits to measure in T-063

| Limit | Why it matters |
|---|---|
| Hyperdrive Free: [100,000 queries a day](https://developers.cloudflare.com/hyperdrive/platform/pricing/), then errors | A busy clinic makes about 4,700 API calls a day (`docs/PILOT.md`), and each call runs several queries. At 10 queries a call that is 47,000, so Free would cover about two clinics |
| Workers Free: 10 ms of processing per call | Sign-in and PDF links use cryptography |
| Server memory and shared processor | 12 clinics with 40 patients a day, during a backup |
| Added delay from the tunnel | Target: under 300 ms for a normal screen, 95% of the time |

If the query limit is the problem, Workers Paid ([$5 a month](https://developers.cloudflare.com/workers/platform/pricing/), about ₹450) removes it and keeps the total inside the cost limit (D-035). That is an owner decision, and only needed at launch.

## Order of work

1. Setup thread: network, server, service accounts, bucket rules, as above. No secrets in chat.
2. T-063: server setup script in `infra/server/` (Postgres, certificate, `cloudflared`, backup timer), Hyperdrive bindings in the API, then the measurements with made-up data.
3. The owner enters the tunnel token, database passwords and the files key where the script asks.
4. T-064: restore a real backup onto a scratch Postgres and compare row counts.
