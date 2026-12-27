// Windows asks the HWND, not the web page, which caption button is under the pointer.
// Electron's hookWindowMessage can observe WM_NCHITTEST but can't supply its return value.
#include <node_api.h>
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <cstring>

namespace {
constexpr UINT kButtonState = WM_APP + 0x534;  // See window-controls.mjs
constexpr UINT_PTR kSubclass = 1;

struct Button {
  // Physical pixels from the client area's right and top edges. Monitor origins can be negative.
  LONG leftInset = 0, top = 0, rightInset = 0, bottom = 0;
  bool captured = false;
  unsigned state = 0;

  bool contains(HWND win, POINT p) const {
    RECT client;
    if (leftInset <= rightInset || !GetClientRect(win, &client)) return false;
    return p.x >= client.right - leftInset && p.x < client.right - rightInset &&
           p.y >= top && p.y < bottom;
  }

  void show(HWND win, unsigned value) {
    if (state != value) PostMessageW(win, kButtonState, value, 0);
    state = value;
  }
};

LRESULT CALLBACK Caption(HWND win, UINT msg, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR ref) {
  auto* button = reinterpret_cast<Button*>(ref);
  switch (msg) {
    case WM_NCHITTEST: {
      POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
      if (!ScreenToClient(win, &p) || !button->contains(win, p)) break;
      // Let Chromium retain its resize borders, including where they overlap the cap.
      const auto hit = DefSubclassProc(win, msg, w, l);
      return hit == HTCLIENT ? HTMAXBUTTON : hit;
    }
    case WM_NCMOUSEMOVE:
      if (w == HTMAXBUTTON) {
        if (!button->state) {
          TRACKMOUSEEVENT track{sizeof(track), TME_LEAVE | TME_NONCLIENT, win, 0};
          TrackMouseEvent(&track);
          button->show(win, 1);
        }
        return DefWindowProcW(win, msg, w, l);
      }
      [[fallthrough]];
    case WM_NCMOUSELEAVE:
      if (!button->captured) button->show(win, 0);
      break;
    case WM_NCLBUTTONDOWN:
    case WM_NCLBUTTONDBLCLK:
      // Windows' stock caption rectangle differs from our button. Capture until release so
      // dragging off cancels the click, then let Windows perform the usual system command.
      if (w == HTMAXBUTTON) {
        SetCapture(win);
        button->captured = GetCapture() == win;
        button->show(win, button->captured ? 2 : 0);
        return 0;
      }
      break;
    case WM_MOUSEMOVE:
    case WM_LBUTTONUP:
      if (button->captured) {
        const bool inside = button->contains(win, {GET_X_LPARAM(l), GET_Y_LPARAM(l)});
        if (msg == WM_MOUSEMOVE) button->show(win, inside ? 2 : 0);
        else {
          ReleaseCapture();
          if (inside) PostMessageW(win, WM_SYSCOMMAND, IsZoomed(win) ? SC_RESTORE : SC_MAXIMIZE, 0);
        }
        return 0;
      }
      if (msg == WM_MOUSEMOVE) button->show(win, 0);
      break;
    case WM_CAPTURECHANGED:
    case WM_CANCELMODE:
      button->captured = false;
      button->show(win, 0);
      break;
    case WM_NCDESTROY:
      RemoveWindowSubclass(win, Caption, id);
      delete button;
      break;
  }
  return DefSubclassProc(win, msg, w, l);
}

napi_value SetButton(napi_env env, napi_callback_info info) {
  size_t argc = 5, bytes = 0;
  napi_value args[5];
  void* buffer = nullptr;
  HWND win = nullptr;
  int32_t edges[4];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 5 ||
      napi_get_buffer_info(env, args[0], &buffer, &bytes) != napi_ok || bytes != sizeof(win)) {
    return napi_throw_type_error(env, nullptr, "Expected HWND and four edges"), nullptr;
  }
  std::memcpy(&win, buffer, sizeof(win));
  if (GetWindowThreadProcessId(win, nullptr) != GetCurrentThreadId()) {
    return napi_throw_error(env, nullptr, "Expected a window on this thread"), nullptr;
  }
  for (int i = 0; i < 4; ++i) {
    if (napi_get_value_int32(env, args[i + 1], &edges[i]) != napi_ok) {
      return napi_throw_type_error(env, nullptr, "Expected integer edges"), nullptr;
    }
  }
  DWORD_PTR ref = 0;
  if (!GetWindowSubclass(win, Caption, kSubclass, &ref)) {
    auto* created = new Button;
    ref = reinterpret_cast<DWORD_PTR>(created);
    if (!SetWindowSubclass(win, Caption, kSubclass, ref)) {
      delete created;
      return napi_throw_error(env, nullptr, "Could not attach caption button"), nullptr;
    }
  }
  auto* button = reinterpret_cast<Button*>(ref);
  button->leftInset = edges[0];
  button->top = edges[1];
  button->rightInset = edges[2];
  button->bottom = edges[3];
  if (edges[0] == 0) {
    button->show(win, 0);
    if (button->captured) ReleaseCapture();
  }
  return nullptr;
}
}  // namespace

NAPI_MODULE_INIT() {
  napi_value set;
  napi_create_function(env, "setButton", NAPI_AUTO_LENGTH, SetButton, nullptr, &set);
  napi_set_named_property(env, exports, "setButton", set);
  return exports;
}
