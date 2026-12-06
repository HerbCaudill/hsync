{
  description = "Hetzner NixOS Subduction sync server for hsync (sync.herbcaudill.com)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    subduction = {
      url = "github:inkandswitch/subduction";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = {
    nixpkgs,
    disko,
    subduction,
    ...
  }: {
    nixosConfigurations.sync = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        disko.nixosModules.disko
        subduction.nixosModules.default
        ./disk-config.nix
        ./configuration.nix
      ];
    };

    # Alternative ARM64 target for Hetzner CAX (Ampere) instances.
    nixosConfigurations.sync-arm64 = nixpkgs.lib.nixosSystem {
      system = "aarch64-linux";
      modules = [
        disko.nixosModules.disko
        subduction.nixosModules.default
        ./disk-config.nix
        ./configuration.nix
      ];
    };
  };
}
