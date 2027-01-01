# hsync Sync Server (Hetzner NixOS)

Self-hosted [Subduction](https://github.com/inkandswitch/subduction) sync server running on a
Hetzner Cloud VM with NixOS, Keyhive authorization (`--auth keyhive`), and Caddy automatic TLS at
`sync.herbcaudill.com`.

## Architecture

- **Subduction** binds to `127.0.0.1:8080` with `--auth keyhive` and `--service-name sync.herbcaudill.com`.
- **Caddy** terminates TLS on ports 80/443 and proxies WebSocket connections to `127.0.0.1:8080`.
- **Signing key** is generated once at `/var/lib/subduction/signing-key` on first boot (mode `0400`).
- **End-to-end encryption**: the server only receives `Relay` access via Keyhive and cannot decrypt
  any document contents.

## Current server

- **Host:** `hsync-sync`, a Hetzner CPX02 in Helsinki (1 vCPU, 1 GB RAM, 20 GB disk), in the "Default" project.
- **DNS:** an `A` record for `sync.herbcaudill.com` at Porkbun. There is no `AAAA` record, because this configuration doesn't set a static IPv6 address.
- **Backups:** none. Each synced device keeps its own copy of the data.

## Initial provisioning (Hetzner Cloud + `nixos-anywhere`)

The NixOS installer needs more memory than the 1 GB server has, so give it more while installing.

1. Create a CPX02 (x86_64) running Ubuntu, with the SSH key listed in `configuration.nix`.
2. Point the DNS `A` record for `sync.herbcaudill.com` to its IP address.
3. Power it off and rescale it to CPX22 with **CPU and RAM only** checked. Expanding the disk would make it impossible to scale back down.
4. Install NixOS from this directory. This erases the server's disk. `--build-on remote` is needed on a Mac, which can't build Linux packages.

```bash
nix run github:nix-community/nixos-anywhere -- --flake .#sync --build-on remote root@<VM_IP>
```

5. Power it off and rescale it back to CPX02.
6. Get the server's verifying key (its Peer ID), which clients use as `--server-key` or `VITE_HSYNC_SERVER_KEY`:

```bash
ssh root@sync.herbcaudill.com 'journalctl -u subduction --no-pager | grep "Peer ID"'
```

For an Arm server (CAX), use `.#sync-arm64` instead.

## Updating

Subduction is installed from upstream's static release build, because compiling it needs far more memory than the server has. To update it, set `subductionRelease` and the checksums in `configuration.nix`, and pin the `subduction` flake input to the same commit. Then test a client against the new version before deploying.

```bash
nix flake update
nixos-rebuild switch --flake .#sync --target-host root@sync.herbcaudill.com --build-host root@sync.herbcaudill.com
```

## Inspecting status

```bash
ssh root@sync.herbcaudill.com 'systemctl status subduction caddy'
ssh root@sync.herbcaudill.com 'curl -s http://127.0.0.1:9091/inspect | jq .'
```
