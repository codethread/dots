# Paseo operations

On `dev`, Mise/Pitchfork owns the single `paseo` daemon and its login startup. Paseo passes its environment to every agent, so **never start it from an agent's shell**: agents would inherit that agent's Botlake identity, model and effort. Pitchfork does not forward the calling shell's environment. The daemon sets only `BL_AUDIENCE=human`, for every session it starts.

The npm CLI (`npm install -g @getpaseo/cli`) is installed separately; the daemon runs `~/.local/bin/paseo`. Keep the desktop app's built-in daemon management off.

## Inspect

Run mise commands from the durable dots checkout:

```sh
cd ~/dev/dots
mise daemons status paseo
paseo daemon status
curl --fail http://127.0.0.1:6767/api/health
```

Paseo reports its own supervisor's PID, a child of the PID mise reports. Use `mise daemons logs paseo` for diagnostics.

## Take over an external daemon

A Paseo started any other way keeps running: the managed daemon exits cleanly and mise reports it `stopped`. **Stopping Paseo terminates its agents**, so use a quiet window and an ordinary terminal, not a Paseo session. Do not pass `--keep-terminals`: kept terminals retain the old environment.

```sh
cd ~/dev/dots
paseo daemon stop && mise daemons start paseo
```

## Restart

`paseo daemon restart` replaces only the worker and keeps the supervisor's environment. To pick up environment changes, use `mise daemons restart paseo`, which also terminates agents.
