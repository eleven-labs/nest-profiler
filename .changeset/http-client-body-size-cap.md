---
'@eleven-labs/nest-profiler-http': minor
'@eleven-labs/nest-profiler': patch
---

Cap the request and response bodies the HTTP Client panel captures. A body was stored whole, whatever its size: a 36 MB API export captured with `captureResponseBody` produced a 66 MB profile and a 110 MB panel the browser could not render. Bodies are now capped at 64 KB of serialized JSON by default (`maxBodySize`, `0` keeps the previous behaviour), and a larger body is stored as its size and a 1 KB preview — without being serialized at all when its size is known up front, from a string, a buffer or the `content-length` header. Inner caps can be set with `bodyCaptureLimits`. The core's `large-payload` rule reads the original size of a truncated body, so the call is still tagged.
