# Hosting design: Mumbai database server and Cloudflare

Status: **server created, nothing installed on it yet** (2026-12-24). The setup scripts, the API's Hyperdrive bindings and the load test exist and pass on a local copy (T-063). The tunnel, Workers VPC, Hyperdrive and the real server are still untried. [infra/server/README.md](../infra/server/README.md) has the steps. T-063 must also pass there, with made-up data, before anything real is stored. It replaces the Supabase plan in D-024 only once that test passes.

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
- One Workers VPC service (type TCP, protocol PostgreSQL) through the tunnel `soma-db`. Its hostname is `db.soma.internal`: only the server resolves it, to `127.0.0.1`, and the certificate carries that name.
- The tunnel uses QUIC only (outgoing UDP 7844). [Workers VPC does not work](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/) over the tunnel's fallback, HTTP/2 on TCP.
- **Open risk:** Cloudflare lists an error [`destination_ip_prohibited`](https://developers.cloudflare.com/workers-vpc/reference/troubleshooting/) and does not say whether a loopback address causes it. If it does, the smallest change is to let Postgres also listen on `10.10.0.2` and point the name there. The firewall still closes that port to everyone.
- The setup script makes the app roles' passwords itself and sends them straight to Cloudflare. Nobody types or sees them. The API Worker holds no database password.
- Table changes go in from the owner's computer with `infra/server/migrate.sh`, through Google's sign-in proxy. GitHub has no route to the database.
- Four Hyperdrive configurations, all with **caching disabled** (patient rows must never be cached, and row security depends on who is asking) and 5 to 8 connections each:

| Binding | Role | Database |
|---|---|---|
| `HD_CONTROL` | `clinic_app` | control |
| `HD_PATIENT` | `clinic_app` | patient |
| `HD_AUTH` | `clinic_auth` | control |
| `HD_SWEEPER` | `clinic_storage_sweeper` | patient |

Our code sets the user and clinic inside each transaction, which works with Hyperdrive because it [holds one connection per transaction](https://developers.cloudflare.com/hyperdrive/). The migration owner role never gets a Hyperdrive configuration. It has no password except during a migration.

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

## Measured on a local copy (T-063, 2026-12-24)

`infra/server/load/local.py`: the real setup script in an Ubuntu 24.04 container with 1 GB of memory and a quarter of a processor (what an `e2-micro` may use all day), PgBouncer in place of Hyperdrive, the real Worker, and 12 made-up clinics. One visit is 52 calls: check-in, 30 pieces of audio, prescription, approval and sharing.

| Measure | Result |
|---|---|
| Queries per API call | 53.7 on average. 17.9 of them only begin or commit a transaction |
| Queries per clinic day (40 visits) | **111,680**, or 74,400 if Cloudflare does not count begin and commit. Its documentation does not say. The every-minute job and open screens come on top |
| Processing in the Worker, per call | About 25 ms, on this computer and with the test tools included. The free plan allows 10 ms |
| Processing on the server, per call | 29 ms. 12 clinics with 40 patients in 8 hours make 0.9 calls a second: about a tenth of what the server may use all day |
| Most calls a second | 9, ten times the average load |
| Server memory in use, 12 clinics, with a backup | 194 MB of 1,024 at most, no swap. Backup of both small databases: 6 seconds |
| Clinic A reading clinic B | 66 attempts refused. No reply held another clinic's data |

Screen delay, 95% of the time, without the distance to Mumbai:

| Load | Reception | Consultation |
|---|---|---|
| One clinic, server not limited (one try) | 97 ms | 112 ms |
| A busy hour: 4 calls a second | 617 ms | 995 ms |
| The same, with backups one after another | 1,865 ms | 2,300 ms |

**What this means**

- **One clinic is already over the free plan's query limit.** The earlier estimate of 10 queries a call was too low.
- The 300 ms target is **not proven**, and it is at risk. The test holds the server at its all-day speed, while a real `e2-micro` can run up to eight times faster for short periods. But each query also waits for the trip between Cloudflare and the server, and a call makes about 54, most of them one after another.
- Memory is not a problem at this size.
- Making fewer queries per call helps the limit, the delay and the server together. `docks` (the menu of modules) is the slowest call.

**To measure again on the real server:** everything in this section, plus the CPU time and query count that Cloudflare shows. The steps are in [infra/server/README.md](../infra/server/README.md#load-and-isolation-test).

## Limits

| Limit | Why it matters |
|---|---|
| Hyperdrive Free: [100,000 queries a day](https://developers.cloudflare.com/hyperdrive/platform/pricing/), then errors | One clinic with 40 visits makes about 111,680 (see above), so Free covers testing, not a working clinic |
| Workers Free: 10 ms of processing per call | Sign-in and PDF links use cryptography |
| Server memory and shared processor | 12 clinics with 40 patients a day, during a backup |
| Added delay from the tunnel | Target: under 300 ms for a normal screen, 95% of the time |

The query limit is a problem. Workers Paid ([$5 a month](https://developers.cloudflare.com/workers/platform/pricing/), about ₹450) removes it and keeps the total inside the cost limit (D-035). It also lifts the 10 ms processing limit. That is an owner decision, and only needed when the first clinic starts.

## Order of work

1. Setup thread: network, server, service accounts, bucket rules, as above. No secrets in chat.
2. T-063: server setup script in `infra/server/` (Postgres, certificate, `cloudflared`, backup timer), Hyperdrive bindings in the API, then the measurements with made-up data.
3. The owner runs the script and enters the tunnel token and a short-lived Cloudflare API token where it asks. The files key goes into GitHub's secrets.
4. T-064: restore a real backup onto a scratch Postgres and compare row counts.
