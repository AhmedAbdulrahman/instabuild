#!/usr/bin/env bash
# Legacy migration: copies the launcher history file written under the old
# project name to the current location, once. Sourced by start-instabuild.sh.
# Together with the other legacy-* modules, this is the only place that names
# the old project.

migrate_legacy_launcher_history() {
    local new_file="$1"
    local old_file="${HOME}/.automaker_launcher_history"
    if [ ! -f "$new_file" ] && [ -f "$old_file" ]; then
        cp "$old_file" "$new_file" 2>/dev/null || true
    fi
}
