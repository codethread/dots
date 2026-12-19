# Renders templates/claude-settings.base.json for one Claude config dir.
# Args: $home, $shell and $config_dir (the rendered config dir) fill machine
# values; $overlay is the slurped overlay ([] for none) and $overlay_given says
# whether one was asked for. An asked-for overlay must be exactly one JSON
# object: an empty file, null, false, an array or two documents all fail.
# Overlays deep-merge, except permission lists, which combine so overlays list
# only their additions.
if $overlay_given and (($overlay | length) != 1 or ($overlay[0] | type) != "object")
then error("Claude settings overlay must contain one JSON object") else . end
| ($overlay[0] // {}) as $o
| walk(if type == "string" then gsub("@HOME@"; $home) | gsub("@CONFIG_DIR@"; $config_dir) else . end)
| .env.SHELL = $shell
| . as $base | . * $o
| reduce ("allow", "ask", "deny", "additionalDirectories") as $k (.;
    if $o.permissions[$k] then .permissions[$k] = ($base.permissions[$k] + $o.permissions[$k] | unique) else . end)
