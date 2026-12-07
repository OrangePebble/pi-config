{
  config,
  inputs,
  lib,
  pkgs,
  funcs,
  ...
}:
let
  piDir = "${config.xdg.configHome}/pi";
  piPackage = inputs.pi.packages.${pkgs.stdenv.hostPlatform.system}.default;
in
{
  systemd.user.tmpfiles.rules = [ "d /tmp/ai 0700 - - - -" ];

  home.packages = with pkgs; [

    (writeShellScriptBin "pi" ''
      export PI_CODING_AGENT_DIR=${lib.escapeShellArg piDir}
      export CC_SAFETY_NET_HOME=${lib.escapeShellArg "${piDir}/cc-safety-net"}
      export CC_SAFETY_NET_PROJECT_TIGHTEN_ONLY=1
      export PATH=${
        lib.makeBinPath [
          # DonSeTch's installer needs tar/gzip.
          pkgs.gnutar
          pkgs.gzip
        ]
      }:"$PATH"
      exec ${piPackage}/bin/pi "$@"
    '')

    (writeShellScriptBin "donsetch" ''
      exec ${pkgs.nodejs}/bin/node ${lib.escapeShellArg "${piDir}/npm/node_modules/donsetch/bin/donsetch.js"} "$@"
    '')

    # CSV parsing toolkit and JSON processor for agent tools.
    qsv
    jq
  ];

  home.file = {
    ".config/pi/extensions/pi-permission-system/config.json".source =
      funcs.mkMutableConfigSymlink ./permission-system-conf.jsonc;
    ".config/pi/extensions/custom-footer.ts".source = funcs.mkMutableConfigSymlink ./custom-footer.ts;
    ".config/pi/extensions/custom-editor.ts".source = funcs.mkMutableConfigSymlink ./custom-editor.ts;
    ".config/pi/extensions/tmux-hover.ts".source = funcs.mkMutableConfigSymlink ./tmux-hover.ts;
    ".config/pi/extensions/donsetch-fixes.ts".source = funcs.mkMutableConfigSymlink ./donsetch-fixes.ts;
    ".config/pi/extensions/socket-server.ts".source = funcs.mkMutableConfigSymlink ./socket-server.ts;
    ".config/pi/settings.json".source = funcs.mkMutableConfigSymlink ./settings.json;
    ".config/pi/cc-safety-net/policy.json".source = funcs.mkMutableConfigSymlink ./safety-net.json;
    ".config/pi/models.json".source = funcs.mkMutableConfigSymlink ./models.jsonc;
    ".config/pi/themes/carbonfox.json".source = funcs.mkMutableConfigSymlink ./carbonfox.json;
    ".config/pi/APPEND_SYSTEM.md".source = funcs.mkMutableConfigSymlink ./APPEND_SYSTEM.md;
    ".config/donsetch/donsetch.toml".text = ''
      [browser]
      chromium_path = "${pkgs.chromium}/bin/chromium"
    '';
    ".config/pi/cell-actions".source = pkgs.fetchzip {
      extension = "tar.gz";
      url = "https://codeload.github.com/EJX537/pi-cell-actions/tar.gz/40149333828f33d77f5eb2d83c985514b4f5dc03";
      hash = "sha256-oFCiXUjQ68uE68NGbDWfOY9KFDIRmW/ZaNIWChyCSBg=";
    };
  };
}
