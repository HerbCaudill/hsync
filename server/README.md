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

## Initial provisioning (Hetzner Cloud + `nixos-anywhere`)

1. Create a small Hetzner Cloud VM (e.g. `cx22` x86_64 or `cax11` arm64) with your SSH key.
2. Add your SSH public key to `users.users.root.openssh.authorizedKeys.keys` in `configuration.nix`.
3. Point DNS `A` (and `AAAA`) for `sync.herbcaudill.com` to the VM's IP (via Porkbun).
4. Install NixOS onto the VM from this directory:

```bash
# For x86_64 (cx22):
nix run github:nix-community/nixos-anywhere -- --flake .#sync root@<VM_IP>

# For arm64 (cax11):
nix run github:nix-community/nixos-anywhere -- --flake .#sync-arm64 root@<VM_IP>
```

5. Retrieve the server's verifying key (Peer ID) to pass as `--server-key` when running `hsync init`:

```bash
ssh root@sync.herbcaudill.com 'journalctl -u subduction -n 50 --no-pager'
```

## Updating

```bash
nix flake update
nixos-rebuild switch --flake .#sync --target-host root@sync.herbcaudill.com
```

## Inspecting status

```bash
ssh root@sync.herbcaudill.com 'systemctl status subduction caddy'
ssh root@sync.herbcaudill.com 'curl -s http://127.0.0.1:9091/inspect | jq .'
```
