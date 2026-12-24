# Workout media policy and Bluetooth

**Owner change required before hosted playback can be considered fixed.** No production connection, inspection, change or deployment was performed. The Studio preview has its own policy. A frontend release alone does not install these Nginx files.

## Where the policy comes from

[personal-apps.conf](../infra/nginx/personal-apps.conf) serves multiple applications. Both the regex location and `@personal_app_fallback` include `/etc/nginx/snippets/personal-apps-security-headers.conf`. That owner-created file is outside the checkout. The repository HTML does not set a CSP. The real snippet contents, any inherited headers and any intermediary policies remain unconfirmed.

If a policy omits `media-src`, its `default-src` can block local blob video. Every enforcing policy applies independently. An additional permissive header cannot relax an existing restriction. Within one policy, replace an existing directive instead of duplicating it. See [MDN media-src](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/media-src) and [multiple policies](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#multiple_content_security_policies).

## Exact owner procedure for a future reviewed change

1. Save the effective config and backup copies privately. Review `sudo nginx -T` locally on the host for the applicable server, both locations, included headers and `add_header_inherit` where available. Inventory all enforced response headers, including comma-separated policy lists, document meta policies and any edge/CDN injection. Compare the host root, Workout base and deep link, and a real sibling app before and after. Do not share a raw config dump. Distinguish report-only policies. Preserve the existing [Nginx header inheritance](https://nginx.org/en/docs/http/ngx_http_headers_module.html#add_header) and all other security headers.
2. For a policy using `default-src` fallback, install [workout-media-map.conf](../infra/nginx/workout-media-map.conf) as `/etc/nginx/snippets/workout-media-map.conf`. Include it **once inside the http block**, before the sites that use the variable.

   ```nginx
   include /etc/nginx/snippets/workout-media-map.conf;
   ```

3. In the existing authoritative header snippet append the literal variable `$workout_media_csp` just before the closing quote of **each affected policy lacking a media directive**. Retain all existing text and the existing header options. The variable supplies the delimiter. Example for the local fixture only, with the original line shown as a comment.

   ```nginx
   # add_header Content-Security-Policy "default-src 'self'; frame-ancestors 'none'" always;
   add_header Content-Security-Policy "default-src 'self'; frame-ancestors 'none'$workout_media_csp" always;
   ```

   The map expands to `; media-src 'self' blob:` only under the case-sensitive `/apps/workout/` path. Its default is empty. For multiple policies in a single header, insert the variable before each applicable policy separator. Do not replace production directives with the abbreviated example.

4. **If the policy already has media-src**, replace that directive's source list in place. Use a separate http-level map for each different old list. For an original `media-src 'self'`, use the following map and substitute `media-src $workout_media_sources` for that directive in the existing header. Preserve its surrounding directives exactly. For a different original list, set the default to that exact list.

   ```nginx
   map $uri $workout_media_sources {
       default "'self'";
       ~^/apps/workout/ "'self' blob:";
   }
   ```

   Do not use the suffix on a policy already containing `media-src`. Apply equivalent path-scoped edits at any additional enforcement layer. If a shared snippet also serves other hosts at the same path, constrain these maps to the Workout host as well. Use `map "$host$uri" ...` with the case-sensitive key `~^www[.]nickbuzzerio[.]com/apps/workout/` in place of the path-only match. Keep sibling policies unchanged. Do not broaden `default-src`, `connect-src`, scripts, frames or other directives. Do not add network media origins, wildcards or data URLs.
5. Review the diff. Run `sudo nginx -t` and only after owner approval and a successful check use the host's normal reload procedure, e.g. `sudo systemctl reload nginx`. Neither this instruction nor the repository workflow changes the live server automatically.

## Validation

- From the checkout run `pnpm build`, then on Linux run `pnpm test:nginx --nginx /path/to/nginx` or `pnpm test:nginx` with Docker. The disposable server uses the real reference include and map, a built release, a similarly named sibling and two sample CSPs. It verifies exact header sets on static files, fallback and error routes, including unchanged non-Workout policies. It cannot reproduce uninspected production headers.
- Run `pnpm test:e2e tests/e2e/rowing.spec.ts`. The isolated Chromium document test uses an original local video under two simultaneously enforced policies. It checks a playable blob, a cross-origin media violation before any network request, and the failure when one restrictive fallback remains.
- After a separately authorized host change, inspect fresh network document responses with a clean profile. Example read-only commands for the future operator follow. Repeat for a known sibling URL. Compare **all** enforced CSPs, other security headers, status, caching and redirects with the baseline.

  ```sh
  curl -sS -D - -o /dev/null https://www.nickbuzzerio.com/
  curl -sS -D - -o /dev/null https://www.nickbuzzerio.com/apps/workout/
  curl -sS -D - -o /dev/null https://www.nickbuzzerio.com/apps/workout/index.html
  curl -sS -D - -o /dev/null https://www.nickbuzzerio.com/apps/workout/settings
  ```

- Verify the effective Workout media list is exactly `'self' blob:`. Compare the service worker's cached document with the network response. An old precached HTML response can retain old headers after a server-only change. Test a fresh profile and an updated installation, allowing normal worker activation after saving edits. Do not clear household storage. Open a known locally playable file, try preview and interactive strokes, replace the file, and inspect CSP violations. Keep external-media probes in the isolated test.

## Rollback

Restore the original snippet, server and intermediary policies from the backup. Remove the new map include only after every reference to its variable has been removed. Validate with `sudo nginx -t`, reload using the same owner procedure, then repeat the header comparisons for both Workout paths, the host and the sibling. Keep data and service-worker storage intact. Until the policy is corrected, the built-in lake remains available. Rolling back a static release does not roll back host headers.

## Bluetooth is independent of media policy

Use a top-level secure context with BLE, site permission and a supported browser. Same-computer loopback is appropriate for development. Plain HTTP over a LAN is unsuitable. Requesting a new device needs a direct user action. Current Chrome on Windows or Android is a practical first choice. Browser, OS, radio and managed-device policies still matter. Do not assume all Chromium builds or mobile browsers support the API. See [Chrome Web Bluetooth](https://developer.chrome.com/docs/capabilities/bluetooth) and [MDN Web Bluetooth security](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API#security_considerations).

[Permissions Policy for Bluetooth](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/bluetooth) defaults to self. No additional header is normally needed for a first-party tab. Check for an explicit denial such as `bluetooth=()`. If present, a separate reviewed host change would need to allow `bluetooth=(self)` for Workout while retaining every other directive and sibling setting. An embedded preview can have additional restrictions. Prefer opening Workout directly. No relaxation of network CSP, backend, paid service, microphone or location data collection by the app is required.
