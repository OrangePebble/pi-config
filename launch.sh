#!/usr/bin/env bash

flags=()
case "${PWD##*/}" in
    cad-*)
        ;;
    *)
        flags+=(--exclude-tools 'mcp__*')
        ;;
esac
exec pi "${flags[@]}" "$@"
