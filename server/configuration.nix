{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}: let
  domain = "sync.herbcaudill.com";
  keyFile = "/var/lib/subduction/signing-key";
in {
  imports = [
    (modulesPath + "/profiles/qemu-guest.nix")
  ];

  # Hetzner Cloud VM bootloader and networking
  boot.loader.grub = {
    enable = true;
    efiSupport = true;
    efiInstallAsRemovable = true;
  };
  boot.initrd.availableKernelModules = ["ahci" "xhci_pci" "virtio_pci" "virtio_scsi" "sd_mod" "sr_mod"];

  networking = {
    hostName = "hsync-sync";
    useDHCP = lib.mkDefault true;
    firewall = {
      enable = true;
      allowedTCPPorts = [22 80 443];
    };
  };

  time.timeZone = "UTC";

  # Harden SSH (key-only root login for nixos-rebuild / nixos-anywhere)
  services.openssh = {
    enable = true;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "prohibit-password";
    };
  };

  # Replace with Herb's SSH public key before deploying via nixos-anywhere.
  users.users.root.openssh.authorizedKeys.keys = [
    # "ssh-ed25519 AAAA... herb@macbook"
  ];

  # Generate a persistent 32-byte hex signing key on first boot if absent.
  systemd.tmpfiles.rules = [
    "d /var/lib/subduction 0750 subduction subduction -"
  ];

  systemd.services.subduction-keygen = {
    description = "Generate persistent Subduction signing key if missing";
    wantedBy = ["multi-user.target"];
    before = ["subduction.service"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = "subduction";
      Group = "subduction";
      UMask = "0077";
    };
    script = ''
      if [ ! -f ${keyFile} ]; then
        ${pkgs.openssl}/bin/openssl rand -hex 32 > ${keyFile}
        chmod 0400 ${keyFile}
      fi
    '';
  };

  # Subduction sync server with Keyhive authorization
  services.subduction = {
    user = "subduction";
    group = "subduction";
    openFirewall = false;
    server = {
      enable = true;
      socket = "127.0.0.1:8080";
      dataDir = "/var/lib/subduction";
      keyFile = keyFile;
      serviceName = domain;
      auth = "keyhive";
      keyhiveCacheRefresh = true;
      websocket = true;
      longpoll = false;
      logFormat = "json";
      logLevel = "info";
      adminAddr = "127.0.0.1:9091";
    };
  };

  systemd.services.subduction = {
    after = ["subduction-keygen.service"];
    requires = ["subduction-keygen.service"];
  };

  # Caddy TLS termination and WebSocket reverse proxy
  services.caddy = {
    enable = true;
    virtualHosts.${domain}.extraConfig = ''
      reverse_proxy 127.0.0.1:8080
    '';
  };

  # Automatic garbage collection for Nix store
  nix = {
    settings = {
      experimental-features = ["nix-command" "flakes"];
      auto-optimise-store = true;
    };
    gc = {
      automatic = true;
      dates = "weekly";
      options = "--delete-older-than 14d";
    };
  };

  environment.systemPackages = with pkgs; [
    curl
    jq
    openssl
  ];

  system.stateVersion = "26.05";
}
