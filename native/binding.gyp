{
  "targets": [{
    "target_name": "snap",
    "sources": [ "snap.cc" ],
    "libraries": [ "comctl32.lib", "user32.lib" ],
    "defines": [ "NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "NOMINMAX" ]
  }]
}
