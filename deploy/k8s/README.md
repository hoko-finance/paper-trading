# Hoko Paper Trading on Kubernetes

English | [中文](README.zh.md)

Plain manifests with [Kustomize](https://kustomize.io) (built into
`kubectl apply -k`), using the prebuilt images
`ghcr.io/hoko-finance/paper-trading-{server,gateway}`.

```
base/                  shared by every install
  app.yaml             Deployment hoko-paper-app (gateway + api in one Pod) + Service hoko-paper
  engine.yaml          Deployment hoko-paper-engine (exactly one, Recreate)
overlays/
  external-db/         recommended: managed PostgreSQL 18 + Redis 8
  bundled-db/          trying it out: PostgreSQL + Redis as StatefulSets in the cluster
```

## Install

```bash
cd overlays/external-db          # or overlays/bundled-db
cp config.env.example config.env
cp secrets.env.example secrets.env
# edit both (bundled-db: secrets.env.example has a one-line command that fills it)
kubectl create namespace hoko-paper
kubectl apply -n hoko-paper -k .
kubectl -n hoko-paper rollout status deploy/hoko-paper-app
```

`config.env` and `secrets.env` are ignored by git; keep `secrets.env`
(`HOKO_MASTER_KEY` is needed to read the data again).

## Login: privy, over HTTPS

Both overlays default to `HOKO_AUTH_MODE=privy`. On a cluster other people can
reach, that is the only mode: `local` has no login and the api refuses every
request that does not come from localhost. Serve the app over HTTPS (see
`overlays/external-db/ingress.example.yaml`), add that origin to your Privy
app's allowed origins, and set it as `HOKO_PUBLIC_ORIGIN`.

`local` is only for yourself, through a port-forward (clear the `HOKO_PRIVY_`
keys and `HOKO_TRUST_PROXY`):

```bash
kubectl -n hoko-paper port-forward svc/hoko-paper 8080:80   # http://localhost:8080
```

## How it fits together

- **Migrations** run as an init container of both Deployments, under a
  Postgres advisory lock: any number may start at once (a rollout, the
  engine, a restart) and the later ones find nothing to do. The api and the
  engine refuse to start on a database that still lacks migrations.
- **gateway + api share one Pod**: the api listens on `127.0.0.1:3001` only,
  and the gateway proxies `/api` there. The api's probes are `exec`, since
  the kubelet cannot reach a loopback port.
- **The engine must run exactly once** (no leader election): `replicas: 1`,
  `strategy: Recreate`. Never scale it or put it under an autoscaler. Its
  liveness probe (`hoko-server engine-health`) restarts it when its event
  loop is blocked or no task completed for 2 minutes.
- **Redis** must use `maxmemory-policy noeviction`: evicted keys would be
  lost locks and queues.

## Update, pin a version

The images default to `latest`. To pin, set the same `newTag` for both images
in your overlay's `kustomization.yaml` (e.g. `0.5.0`, `0.5`, or
`sha-<7 chars>`), then `kubectl apply -n hoko-paper -k .` again. With
`latest`, `kubectl -n hoko-paper rollout restart deploy/hoko-paper-app
deploy/hoko-paper-engine` pulls the newest images.

## License

The Elastic License 2.0 lets you run this for yourself or your organization,
on your own cluster. It does not let you offer it to others as a hosted or
managed service.
