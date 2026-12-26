# Restart IPC and uninstall restoration

## Installed change

`DESKTOP_RESTART_IPC` adds a Host -> main.js message:

```text
{ "type": "dsh-purge-restart" }
```

The patched `main.js` handles it with:

```js
app.relaunch();
quitWithoutConfirmation();
```

It is the preferred desktop restart path for Apply and hot-install. The
external helper remains only as a fallback when the IPC-ready marker is absent.

## Ready marker

The patched `main.js` writes:

```text
%TEMP%\dsh-purge-restart-ipc-ready
```

The plugin must not send the native IPC before this marker exists; the running
main may still be the unpatched process.

## Uninstall restoration checklist

1. Stop using the helper for native-capable restarts.
2. Remove the Host -> main IPC sender from the plugin.
3. Restore `main.js` from its `.dshpurge.bak` backup.
4. Remove the `dsh-purge-restart-ipc-ready` marker.
5. Remove restart helper temp scripts, alive files, and window-recover markers.
6. Verify the restored main starts and `app.relaunch()` behavior is unchanged.
7. Keep user profile changes and user prompt customizations intact.

Do not leave a half-installed native restart handler after the plugin is
removed.
