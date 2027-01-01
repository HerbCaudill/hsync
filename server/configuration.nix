{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}: let
  domain = "sync.herbcaudill.com";
  keyFile = "/var/lib/subduction/signing-key";

  # Upstream's static release build. Compiling Subduction needs far more memory than this server has.
  # Keep it on the same commit as the `subduction` flake input, whose NixOS module passes its flags.
  subductionRelease = "v0.23.0-nightly.2026-12-19";
  subductionBinary =
    {
      x86_64-linux = {
        name = "subduction-linux-x86_64-musl-0.23.0";
        sha256 = "734feda815cec18e3a6aacce7372e3d0705d9e407e8d298aaa7c64f40c42dbc4";
      };
      aarch64-linux = {
        name = "subduction-linux-aarch64-musl-0.23.0";
        sha256 = "6c053b94e5703675f703ae53e066d4fee2689c7d79d7257c29d4cee306c0ab55";
      };
    }
    .${pkgs.stdenv.hostPlatform.system};
  subductionPackage = pkgs.runCommand "subduction-cli-${subductionRelease}" {} ''
    install -Dm755 ${pkgs.fetchurl {
      url = "https://github.com/inkandswitch/subduction/releases/download/${subductionRelease}/${subductionBinary.name}";
      inherit (subductionBinary) sha256;
    }} $out/bin/subduction_cli
  '';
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

  # Compressed swap gives the 1 GB server room for short memory spikes.
  zramSwap.enable = true;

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

  users.users.root.openssh.authorizedKeys.keys = [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIyT5WcJChCgt3XUCELXtQEj0DNOrv3qKnJsvjRb6dy2 herb@macbook"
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
    package = subductionPackage;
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
