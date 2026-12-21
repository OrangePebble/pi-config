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
  hasFreecadMcp = inputs ? freecad-mcp;
in
{
  systemd.user.tmpfiles.rules = [ "d /tmp/ai 0700 - - - -" ];

  home.packages =
    with pkgs;
    [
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

      qsv
      jq
    ]
    ++ lib.optionals hasFreecadMcp [
      (writeShellScriptBin "freecad-mcp" ''
        export UV_PROJECT_ENVIRONMENT=${lib.escapeShellArg "${config.xdg.cacheHome}/freecad-mcp/venv"}
        export UV_PYTHON_DOWNLOADS=never
        exec ${pkgs.uv}/bin/uv run --frozen --no-dev \
          --project ${inputs.freecad-mcp} \
          --python ${pkgs.python313}/bin/python3 \
          freecad-mcp "$@"
      '')
    ];

  home.shellAliases.pi = "${pkgs.bash}/bin/bash ${lib.escapeShellArg (funcs.relativeToAbsoluteConfigPath ./launch.sh)}";

  home.file = {
    ".config/pi/settings.json".source = funcs.mkMutableConfigSymlink ./settings.json;
    ".config/pi/mcp.json".source = funcs.mkMutableConfigSymlink ./mcp.json;
    ".config/pi/session-title.json" = {
      source = funcs.mkMutableConfigSymlink ./session-title.json;
      force = true;
    };
    ".config/pi/extensions/session-title".source =
      funcs.mkMutableConfigSymlink ./extensions/session-title;
    ".config/pi/models.json".source = funcs.mkMutableConfigSymlink ./models.jsonc;
    ".config/pi/themes/carbonfox.json".source = funcs.mkMutableConfigSymlink ./theme.json;
    ".config/pi/APPEND_SYSTEM.md".source = funcs.mkMutableConfigSymlink ./APPEND_SYSTEM.md;

    ".config/pi/extensions/pi-permission-system/config.json".source =
      funcs.mkMutableConfigSymlink ./permission-system-conf.jsonc;
    ".config/pi/cc-safety-net/policy.json".source = funcs.mkMutableConfigSymlink ./safety-net.json;
    ".config/donsetch/donsetch.toml".text = ''
      [browser]
      chromium_path = "${pkgs.chromium}/bin/chromium"
    '';

    ".config/pi/extensions/custom-footer.ts".source =
      funcs.mkMutableConfigSymlink ./extensions/custom-footer.ts;
    ".config/pi/extensions/custom-editor.ts".source =
      funcs.mkMutableConfigSymlink ./extensions/custom-editor.ts;
    ".config/pi/extensions/tmux-hover.ts".source =
      funcs.mkMutableConfigSymlink ./extensions/tmux-hover.ts;
    ".config/pi/extensions/donsetch-fixes.ts".source =
      funcs.mkMutableConfigSymlink ./extensions/donsetch-fixes.ts;
    ".config/pi/extensions/ignorable-mcps.ts".source =
      funcs.mkMutableConfigSymlink ./extensions/ignorable-mcps.ts;
    # Slop modified version of: https://github.com/EJX537/pi-cell-actions
    ".config/pi/cell-actions".source = funcs.mkMutableConfigSymlink ./extensions/cell-actions;
  };
}
