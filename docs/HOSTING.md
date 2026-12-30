# Hosting design: Mumbai database server and Cloudflare

Status (2026-12-24): **the API runs on this server, next to the databases.** That is the shape of production ([below](#without-the-5-plan-the-api-on-the-same-server-t-118-2026-12-24)). It has run there with made-up data since 2026-12-24 behind `api.anatomlabs.in`. Real data starts with `infra/server/start-real.sh`, once ([DEPLOY.md](DEPLOY.md)). The first shape, with the API on Cloudflare, is kept as the way back and is described first.

## The way back: the API on Cloudflare

Not in use. Everything here about the server, the network, Postgres, buckets and backups is also true for the shape in use; Hyperdrive and Workers VPC are not needed there.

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

Razorpay has no IPv6 address (seen 2026-12-30), so the server's calls to it go through the clinic site on Cloudflare, `/relay/razorpay/` (`infra/deploy/pages-site.mjs`, T-180). Check any new outside service for an IPv6 address first.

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
| `soma-files-api` | The API | Read, write and delete objects in the files bucket, and read that bucket's settings | One key, entered by the owner in the server’s own settings |
| `soma-backup-check` | GitHub, daily check (`backup-check.yml`) | Read objects in the backups bucket | None: GitHub signs in through workload identity federation, limited to this repository's `main` branch |

- **Files bucket** `soma-518619-files`: soft delete off, versioning off, uniform access, public access prevented. Lifecycle: delete anything under `scribe-audio/` after 1 day, as a last resort behind the five-minute cleanup. The deploy refuses to continue if soft delete or versioning is on.
- **Backups bucket** `soma-518619-backups`: uniform access, public access prevented, soft delete 7 days. Lifecycle: delete after 30 days.
- Backups run **on the server** by a timer, not from GitHub, so the database needs no route from GitHub and no backup key exists. Each dump is encrypted with the owner's public GPG key before upload. How to restore, and what is not in a backup: [BACKUPS.md](BACKUPS.md).

## What exists (reported by the setup thread, 2026-12-24)

- `soma-db` runs with internal address `10.10.0.2` and external IPv6, without an external IPv4, on `soma-vpc` with the single sign-in rule. Google's form shows $9.74 a month before tax, about ₹900. Default disk snapshots and the Ops Agent are off.
- Not tested: login, outgoing IPv6, the tunnel, GitHub's sign-in.
- "Block project-wide SSH keys" did not save. The setup script sets `block-project-ssh-keys=true` and checks it.
- The server has the `cloud-platform` scope, because the default scope makes storage read-only. What it may do is limited by its one role: create objects in the backups bucket.
- `soma-files-api` has Storage Object User and Storage Legacy Bucket Reader on the files bucket, and no key yet.
- GitHub provider: `projects/594874279420/locations/global/workloadIdentityPools/github-actions/providers/clicking-repo`. It accepts this repository on `main` only. Scheduled workflows run from the default branch, `dev`, so the daily backup check starts itself on `main` and waits for the result (T-064). Google needs no second rule.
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

## Without the $5 plan: the API on the same server (T-118, 2026-12-24)

**Status: in use, and what production runs on.** Measured on a local copy. On the real `e2-micro`, twice the average for 30 minutes was too slow (25 December: 95% of the screens within 4.8 s and 8.5 s, limit 1 s; `.collab/STATUS.md`).

```mermaid
flowchart LR
  browser[Browser] --> pages[Cloudflare Pages<br/>three sites, small /api function]
  pages --> tunnel[Cloudflare Tunnel<br/>api address]
  subgraph mumbai[soma-db]
    tunnel --> cfd[cloudflared]
    cfd --> api[API, Node<br/>127.0.0.1:8787]
    api --> pool[PgBouncer]
    pool --> pg[(Postgres 16)]
  end
  api --> fb[(Files bucket)]
```

No Hyperdrive, Workers VPC, Durable Object or Cloudflare cron. The same API code still builds for Workers, so going back is a deploy, not a rewrite.

### Measured

`infra/server/load/local.py --on-server`: Postgres, the API, the pool, `cloudflared` and backups in one container with 1 GB. 12 clinics with 40 visits in 8 hours make 0.87 calls a second: that is "the average".

| Measure | Result |
|---|---|
| Memory in use, the most seen | 345 MB of 1,024, no swap. The API itself: 131 MB at most |
| Processing per call, all programs together | 57 to 93 ms, of which the API is 24 to 42 ms |
| The average load | About 6% of one processor. An `e2-micro` [may use 25% all day](https://docs.cloud.google.com/docs/compute-area/vcpus) |
| Clinic A reading clinic B | Every attempt refused. No reply held another clinic's data |

Google limits an `e2-micro` to a quarter of a processor on average and lets it use up to two for a while. The test does not imitate that. It shows both ends. Delay is for 95% of the screens, without the trip to Mumbai:

| Load | Processors | Calls a second | Reception | Consultation | Failed calls |
|---|---|---|---|---|---|
| 5 times the average, backups one after another | 2 | 5.3 | 241 ms | 241 ms | 0 |
| 10 times the average | 2 | 14.0 | 193 ms | 284 ms | 0 |
| Twice the average | 0.25 | 2.1 | 2,963 ms | 3,341 ms | 0 |
| A busy hour | 0.25 | 3.1 | 3,859 ms | 5,546 ms | 0 |
| As fast as it goes | 0.25 | 4.1 | 7,360 ms | 9,212 ms | 0 |

So the server can carry 12 clinics on average, and short peaks. **A long peak is the weak spot:** about five times the average uses everything the server may use all day, and screens then take seconds. How long a real `e2-micro` may run faster is not in the pages of Google's documentation we could read, so the real server must show it. The next size, `e2-small`, may use twice as much.

| Event | Result |
|---|---|
| API crashes | Answers again after 3 to 5 seconds. In one of two runs, two calls failed |
| API hangs | Restarted by its watch after 52 to 79 seconds |
| Update | No failed call. A new version is tried next to the old one first |
| Faulty new version | Refused, or the old version comes back by itself |
| Recordings left behind by a crash | All deleted within 247 seconds (limit 300) |

### Free limits that remain

- [100,000 calls a day](https://developers.cloudflare.com/pages/functions/pricing/) through the small `/api` function, for all sites together. 12 clinics make about 25,000, plus open screens. After that Cloudflare answers with errors until 05:30 India time.
- 10 ms of processing per call in that function. It only passes the call on. Waiting does not count.
- The site files themselves are free without a limit.

### Compared

| | API on Cloudflare | API on the server |
|---|---|---|
| Extra cost | $5 a month once a clinic works (query limit, 10 ms) | None |
| Trips to Mumbai per call | About 54 | 1 |
| Server or API restarts | Cloudflare part stays up, but nothing works without the database | Everything on `/api` is down for the restart. The site pages still open |
| A long peak | Only the database competes for the processor | The API, the database and backups share a quarter of a processor |
| If someone breaks into the API | They are not on the database server | They are, in a sandbox: no database files, backup rights or owner sign-in |
| Updates | GitHub does it | The owner runs one command. GitHub has no way in |
| Keeping it healthy | Cloudflare | We do: Node updates, the watch, disk space |
| Who notices when it is down | Nobody | A free outside check that emails the owner (next section) |

### Sign-in limits

The API is one process here, so it counts sign-in tries itself, with the same limits as Upstash gave the Worker. A restart clears the counts; codes still expire and still allow only a few tries each. On Cloudflare many copies run at once, so Upstash stays required there: without it, production refuses every sign-in.

### Who notices when it is down

`/api/health` on the clinic's address only says `{"ok":true}` when the site, the tunnel, the API, both databases and the every-minute clean-up all work. A free outside service asks for it every 5 minutes. The owner sets it up once, after the first release:

1. Make a free account at [uptimerobot.com](https://uptimerobot.com/free-uptime-monitoring/) with the email address you read most. No card is needed.
2. **New monitor**, type **Keyword**. URL: `https://app.soma.anatomlabs.in/api/health`. Keyword: `"ok":true`. Alert when the keyword **does not exist**. Interval: 5 minutes. Tick your email address under the alert contacts.
3. Try it: on the server, `sudo systemctl stop soma-api-watch.timer soma-api.socket soma-api`. The email comes within about 10 minutes. Then `sudo systemctl start soma-api.socket soma-api soma-api-watch.timer`, and a second email says that it is up again. Do this before the first patient, never in clinic hours.

The service sees one public address and the word `ok`, nothing else.

## Limits

| Limit | Why it matters |
|---|---|
| Only with the API on Cloudflare: Hyperdrive Free: [100,000 queries a day](https://developers.cloudflare.com/hyperdrive/platform/pricing/), then errors | One clinic with 40 visits makes about 111,680 (see above), so Free covers testing, not a working clinic |
| Only with the API on Cloudflare: Workers Free: 10 ms of processing per call | Sign-in and PDF links use cryptography |
| Server memory and shared processor | 12 clinics with 40 patients a day, during a backup |
| Added delay from the tunnel | Target: under 300 ms for a normal screen, 95% of the time |

With the API on Cloudflare the query limit is a problem. Workers Paid ([$5 a month](https://developers.cloudflare.com/workers/platform/pricing/), about ₹450) removes it and keeps the total inside the cost limit (D-035). It also lifts the 10 ms processing limit. The API on the server avoids both, so the plan is not needed now.

## Still to prove on the real server

The 30-minute load test and a restore of a real backup. The owner's commands are in `.collab/reports/T-121.md` and `.collab/reports/T-064.md`.
