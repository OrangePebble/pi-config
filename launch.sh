#!/usr/bin/env bash

tools="read,bash,edit,write,codemode"
flags=()
case "${PWD##*/}" in
  cad-*)
    tools+=",mcp__freecad__*"
    ;;
  *)
    # --tools without an mcp__ entry keeps MCP tools reachable via codemode.
    flags+=(--exclude-tools 'mcp__*')
    ;;
esac

flags=(--tools "$tools" "${flags[@]}")
exec pi "${flags[@]}" "$@"
