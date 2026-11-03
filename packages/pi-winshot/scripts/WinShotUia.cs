// Native UI Automation engine for uia.ps1 (C# 5: compiled by Windows PowerShell's Add-Type).
// The managed System.Windows.Automation client misses most Win32, WinForms and Chromium controls;
// the COM client (IUIAutomation) sees what Narrator sees.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Interop.UIAutomationClient;

public static class WinShotUia {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr h, int msg, IntPtr w, IntPtr l, int flags, int ms, out IntPtr result);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, int msg, IntPtr w, string l, int flags, int ms, out IntPtr result);

  const int RuntimeId = 30000, Bounds = 30001, ControlType = 30003, Name = 30005, Enabled = 30010, NativeHwnd = 30020,
    Password = 30019, Offscreen = 30022, ValueAvail = 30043, ValueValue = 30045, ToggleAvail = 30041,
    ToggleStateId = 30086, ExpandAvail = 30028, ExpandStateId = 30070, SelectAvail = 30036, Selected = 30079;
  const int PInvoke = 10000, PValue = 10002, PExpand = 10005, PSelectItem = 10010, PToggle = 10015,
    PScrollItem = 10017, PLegacy = 10018;

  static readonly string[] Types = { "Button", "Calendar", "CheckBox", "ComboBox", "Edit", "Hyperlink", "Image",
    "ListItem", "List", "Menu", "MenuBar", "MenuItem", "ProgressBar", "RadioButton", "ScrollBar", "Slider",
    "Spinner", "StatusBar", "Tab", "TabItem", "Text", "ToolBar", "ToolTip", "Tree", "TreeItem", "Custom",
    "Group", "Thumb", "DataGrid", "DataItem", "Document", "SplitButton", "Window", "Pane", "Header",
    "HeaderItem", "Table", "TitleBar", "Separator", "SemanticZoom", "AppBar" };
  // Containers that only add nesting; printed only when they carry a name.
  static readonly HashSet<string> Structural = new HashSet<string> { "Pane", "Group", "Custom", "Document",
    "Window", "TitleBar", "ToolBar", "StatusBar", "Header", "ScrollBar", "Thumb", "Separator", "Image",
    "Table", "List", "Tree", "Menu", "MenuBar", "Tab" };

  static readonly IUIAutomation A = new CUIAutomation();

  static IUIAutomationCacheRequest Request() {
    var r = A.CreateCacheRequest();
    foreach (var p in new[] { RuntimeId, Bounds, ControlType, Name, Enabled, NativeHwnd, Password, Offscreen, ValueAvail,
      ValueValue, ToggleAvail, ToggleStateId, ExpandAvail, ExpandStateId, SelectAvail, Selected }) r.AddProperty(p);
    return r;
  }

  static object P(IUIAutomationElement e, int id) { try { return e.GetCachedPropertyValue(id); } catch { return null; } }
  static bool Flag(IUIAutomationElement e, int id) { var v = P(e, id); return v is bool && (bool)v; }
  static int Int(IUIAutomationElement e, int id) { var v = P(e, id); return v is int ? (int)v : -1; }
  static string TypeOf(IUIAutomationElement e) { int i = e.CachedControlType - 50000; return i >= 0 && i < Types.Length ? Types[i] : "Unknown"; }
  static string Short(object o, int n) {
    var s = o as string; if (s == null) return "";
    s = Regex.Replace(s, @"\s+", " ").Trim();
    return s.Length > n ? s.Substring(0, n) + "..." : s;
  }

  // One compact line per element, or null for unnamed structural containers.
  static string Describe(IUIAutomationElement e, string id, bool rects) {
    string type = TypeOf(e), name = Short(e.CachedName, 100);
    if (name.Length == 0 && Structural.Contains(type)) return null;
    var sb = new StringBuilder(id).Append(' ').Append(type);
    if (name.Length > 0) sb.Append(" \"").Append(name).Append('"');
    if ((type == "Edit" || type == "ComboBox" || type == "Spinner") && Flag(e, ValueAvail) && !Flag(e, Password)) {
      var v = Short(P(e, ValueValue), 80);
      if (v.Length > 0) sb.Append(" value=\"").Append(v).Append('"');
    }
    if (Flag(e, ToggleAvail)) { int t = Int(e, ToggleStateId); if (t >= 0 && t <= 2) sb.Append(new[] { " [Off]", " [On]", " [Indeterminate]" }[t]); }
    if ((type == "TreeItem" || type == "ComboBox") && Flag(e, ExpandAvail)) { int s = Int(e, ExpandStateId); if (s == 0) sb.Append(" collapsed"); else if (s == 1) sb.Append(" expanded"); }
    if (Flag(e, SelectAvail) && Flag(e, Selected)) sb.Append(" selected");
    if (rects) {
      var r = e.CachedBoundingRectangle;
      if (r.right > r.left) sb.AppendFormat(" @{0},{1} {2}x{3}", r.left, r.top, r.right - r.left, r.bottom - r.top);
    }
    var en = P(e, Enabled); if (en is bool && !(bool)en) sb.Append(" disabled");
    if (Flag(e, Offscreen)) sb.Append(" offscreen");
    return sb.ToString();
  }

  class Walk {
    public IUIAutomationTreeWalker W = A.ControlViewWalker;
    public IUIAutomationCacheRequest Req = Request();
    public int Max, Visited, ItemCap; public bool Rects;
    public List<string> Lines = new List<string>(), Refs = new List<string>();
    static bool IsItem(IUIAutomationElement e) { int t = e.CachedControlType; return t == 50007 || t == 50029 || t == 50024; } // ListItem, DataItem, TreeItem
    public void Run(IUIAutomationElement el, int indent) {
      if (Visited >= Max) return;
      Visited++;
      int next = indent;
      try {
        string line = Describe(el, "e" + (Refs.Count + 1), Rects);
        if (line != null) {
          // Some HWND roots do not return a cached RuntimeId; ask once directly.
          var rid = P(el, RuntimeId) as int[] ?? el.GetRuntimeId() as int[];
          Refs.Add(rid == null ? "" : string.Join(".", rid));
          Lines.Add(new string(' ', indent * 2) + line);
          next = indent + 1;
        }
        var child = W.GetFirstChildElementBuildCache(el, Req);
        int items = 0, skipped = 0;
        while (child != null && Visited < Max) {
          // Long lists (file rows, search results) cost thousands of tokens; show the first ItemCap.
          if (ItemCap > 0 && IsItem(child) && ++items > ItemCap) { skipped++; Visited++; }
          else Run(child, next);
          child = W.GetNextSiblingElementBuildCache(child, Req);
        }
        if (skipped > 0) Lines.Add(new string(' ', next * 2) + "... " + skipped + " more items (pass filter to find one)");
      } catch (COMException) { } // element vanished mid-walk
    }
  }

  static Walk Read(IntPtr hwnd, int max, bool rects, int itemCap) {
    var w = new Walk { Max = max, Rects = rects, ItemCap = itemCap };
    w.Run(A.ElementFromHandleBuildCache(hwnd, w.Req), 0);
    return w;
  }

  static void SaveRefs(string cachePath, IntPtr hwnd, List<string> refs) {
    var sb = new StringBuilder().Append(hwnd.ToInt64()).Append('\n');
    for (int i = 0; i < refs.Count; i++) sb.Append('e').Append(i + 1).Append('\t').Append(refs[i]).Append('\n');
    File.WriteAllText(cachePath, sb.ToString());
  }

  static List<string> Matching(List<string> lines, string filter) {
    if (string.IsNullOrEmpty(filter)) return lines;
    return lines.FindAll(l => l.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0);
  }

  public static string Tree(long hwnd, string title, int max, bool rects, string filter, string cachePath) {
    var w = Read(new IntPtr(hwnd), max, rects, string.IsNullOrEmpty(filter) ? 25 : 0);
    SaveRefs(cachePath, new IntPtr(hwnd), w.Refs);
    var shown = Matching(w.Lines, filter);
    var head = "window: " + title + "  (" + w.Refs.Count + " elements";
    if (!string.IsNullOrEmpty(filter)) head += ", " + shown.Count + " match \"" + filter + "\"";
    if (w.Visited >= max) head += ", truncated at " + max + " nodes";
    if (IsIconic(new IntPtr(hwnd))) head += ", minimized: actions fail until the user restores it";
    return head + ")\n" + string.Join("\n", shown);
  }

  // Polls until an element line contains `text` (or none does, with gone=true).
  public static string Wait(long hwnd, string title, string text, bool gone, int timeoutMs, int max, string cachePath) {
    var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
    while (true) {
      var w = Read(new IntPtr(hwnd), max, false, 0);
      var hits = Matching(w.Lines, text);
      if (gone ? hits.Count == 0 : hits.Count > 0) {
        SaveRefs(cachePath, new IntPtr(hwnd), w.Refs);
        return gone ? "ok gone: no element matches \"" + text + "\"" : "ok found in " + title + "\n" + string.Join("\n", hits);
      }
      if (DateTime.UtcNow >= deadline) throw new TimeoutException("timed out after " + timeoutMs + " ms waiting for \"" + text + "\"" + (gone ? " to disappear" : ""));
      Thread.Sleep(300);
    }
  }

  static T Pattern<T>(IUIAutomationElement e, int id) where T : class { try { return e.GetCurrentPattern(id) as T; } catch (COMException) { return null; } }

  static IUIAutomationElement Resolve(string cachePath, string refId, out IntPtr hwnd) {
    if (!File.Exists(cachePath)) throw new InvalidOperationException("no cached refs; run the tree first");
    var lines = File.ReadAllLines(cachePath);
    hwnd = new IntPtr(long.Parse(lines[0]));
    foreach (var l in lines) {
      var parts = l.Split('\t');
      if (parts.Length != 2 || parts[0] != refId) continue;
      if (parts[1] == "") throw new InvalidOperationException("ref " + refId + " has no stable UIA id; act on a child element instead");
      var ids = Array.ConvertAll(parts[1].Split('.'), int.Parse);
      var el = A.ElementFromHandle(hwnd).FindFirstBuildCache(TreeScope.TreeScope_Subtree, A.CreatePropertyCondition(RuntimeId, ids), Request());
      if (el == null) throw new InvalidOperationException("ref " + refId + " is stale (element gone); run the tree again");
      return el;
    }
    throw new InvalidOperationException("unknown ref " + refId + "; run the tree again");
  }

  static string Click(IUIAutomationElement el) {
    var inv = Pattern<IUIAutomationInvokePattern>(el, PInvoke); if (inv != null) { inv.Invoke(); return "invoke"; }
    var tog = Pattern<IUIAutomationTogglePattern>(el, PToggle); if (tog != null) { tog.Toggle(); return "toggle"; }
    var sel = Pattern<IUIAutomationSelectionItemPattern>(el, PSelectItem); if (sel != null) { sel.Select(); return "select"; }
    var exp = Pattern<IUIAutomationExpandCollapsePattern>(el, PExpand);
    if (exp != null) {
      if (exp.CurrentExpandCollapseState == ExpandCollapseState.ExpandCollapseState_Collapsed) exp.Expand(); else exp.Collapse();
      return "expand/collapse";
    }
    var leg = Pattern<IUIAutomationLegacyIAccessiblePattern>(el, PLegacy);
    if (leg != null && !string.IsNullOrEmpty(leg.CurrentDefaultAction)) { leg.DoDefaultAction(); return "default action"; }
    throw new InvalidOperationException("element supports no click pattern (Invoke/Toggle/SelectionItem/ExpandCollapse/default action)");
  }

  static string SetChecked(IUIAutomationElement el, bool on) {
    var tog = Pattern<IUIAutomationTogglePattern>(el, PToggle);
    if (tog == null) throw new InvalidOperationException("element has no toggle state");
    var want = on ? ToggleState.ToggleState_On : ToggleState.ToggleState_Off;
    for (int i = 0; i < 3 && tog.CurrentToggleState != want; i++) tog.Toggle();
    if (tog.CurrentToggleState != want) throw new InvalidOperationException("toggle did not reach " + want);
    return on ? "check" : "uncheck";
  }

  static string Select(IUIAutomationElement el, string item) {
    if (string.IsNullOrEmpty(item)) {
      var own = Pattern<IUIAutomationSelectionItemPattern>(el, PSelectItem);
      if (own == null) throw new InvalidOperationException("element is not selectable; pass value=<item name> to pick a child item");
      own.Select(); return "select";
    }
    var items = el.FindAllBuildCache(TreeScope.TreeScope_Descendants, A.CreatePropertyCondition(SelectAvail, true), Request());
    for (int pass = 0; pass < 2; pass++)
      for (int i = 0; i < items.Length; i++) {
        var it = items.GetElement(i); var n = it.CachedName ?? "";
        if (pass == 0 ? n == item : n.IndexOf(item, StringComparison.OrdinalIgnoreCase) >= 0) {
          Pattern<IUIAutomationSelectionItemPattern>(it, PSelectItem).Select();
          return "select \"" + Short(n, 60) + "\"";
        }
      }
    throw new InvalidOperationException("no selectable item named \"" + item + "\" inside this element");
  }

  // --- window-message path -----------------------------------------------------------------------
  // UIA pattern calls on Win32-proxied controls can activate the target window; a plain window
  // message to a classic EDIT/BUTTON/LISTBOX/COMBOBOX never does, and returns in milliseconds.

  static IntPtr Send(IntPtr h, int msg, IntPtr w, IntPtr l) {
    IntPtr r;
    if (SendMessageTimeout(h, msg, w, l, 0x2, 5000, out r) == IntPtr.Zero) throw Unanswered();
    return r;
  }
  static IntPtr Send(IntPtr h, int msg, IntPtr w, string l) {
    IntPtr r;
    if (SendMessageTimeout(h, msg, w, l, 0x2, 5000, out r) == IntPtr.Zero) throw Unanswered();
    return r;
  }
  static Exception Unanswered() {
    return new InvalidOperationException("the app did not answer the window message (hung, or running as administrator)");
  }

  static void NotifyParent(IntPtr h, int code) {
    Send(GetParent(h), 0x0111 /* WM_COMMAND */, new IntPtr((code << 16) | (GetDlgCtrlID(h) & 0xFFFF)), h);
  }

  // Returns null when the element is not a classic control, so the caller falls back to UIA.
  static string ViaMessage(IUIAutomationElement el, string action, string value) {
    var hv = P(el, NativeHwnd);
    var h = hv is int ? new IntPtr((int)hv) : IntPtr.Zero;
    if (h == IntPtr.Zero) return null;
    var sb = new StringBuilder(256); GetClassName(h, sb, 256);
    var cls = sb.ToString().ToUpperInvariant();
    bool list = cls.Contains("LISTBOX"), combo = cls.Contains("COMBOBOX");
    bool edit = !combo && cls.Contains("EDIT"), button = cls.Contains("BUTTON");
    if (action == "type" && edit) {
      Send(h, 0x000C /* WM_SETTEXT */, IntPtr.Zero, value ?? "");
      return "set text";
    }
    if (action == "click" && button) {
      Send(h, 0x00F5 /* BM_CLICK */, IntPtr.Zero, IntPtr.Zero);
      return "click";
    }
    var tog = Pattern<IUIAutomationTogglePattern>(el, PToggle);
    if ((action == "check" || action == "uncheck") && button && tog != null) {
      // Read the state through UIA (owner-drawn WinForms checkboxes ignore BM_GETCHECK); reading never activates.
      var want = action == "check" ? ToggleState.ToggleState_On : ToggleState.ToggleState_Off;
      for (int i = 0; i < 3 && tog.CurrentToggleState != want; i++) {
        Send(h, 0x00F5 /* BM_CLICK */, IntPtr.Zero, IntPtr.Zero);
        Thread.Sleep(50);
      }
      if (tog.CurrentToggleState != want) throw new InvalidOperationException("checkbox did not reach the requested state");
      return action;
    }
    if (action == "select" && (list || combo) && !string.IsNullOrEmpty(value)) {
      int idx = Send(h, list ? 0x01A2 : 0x0158 /* LB_/CB_FINDSTRINGEXACT */, new IntPtr(-1), value).ToInt32();
      if (idx < 0) return null; // let UIA try a substring match
      if (list && Send(h, 0x0186 /* LB_SETCURSEL */, new IntPtr(idx), IntPtr.Zero).ToInt32() < 0)
        Send(h, 0x0185 /* LB_SETSEL (multi-select) */, new IntPtr(1), new IntPtr(idx));
      if (combo) Send(h, 0x014E /* CB_SETCURSEL */, new IntPtr(idx), IntPtr.Zero);
      NotifyParent(h, 1 /* LBN_SELCHANGE / CBN_SELCHANGE */);
      return "select \"" + Short(value, 60) + "\"";
    }
    return null;
  }

  public static string Act(string cachePath, string refId, string action, string value, bool allowForeground) {
    if (action == "focus" && !allowForeground)
      throw new InvalidOperationException("focus takes the user's foreground and keyboard; needs allow_foreground (user consent)");
    IntPtr hwnd;
    var el = Resolve(cachePath, refId, out hwnd);
    uint targetPid; GetWindowThreadProcessId(hwnd, out targetPid);
    var fgBefore = GetForegroundWindow();

    string done = ViaMessage(el, action, value), via = "window message";
    if (done == null) {
      via = "UI Automation";
      done = ViaUia(el, action, value);
    }

    Thread.Sleep(150); // let the app react before reading back
    string after;
    try { after = Describe(el.BuildUpdatedCache(Request()), refId, false) ?? refId; } catch (COMException) { after = refId + " (element gone after action)"; }
    var result = "ok " + done + " via " + via + ": " + after;
    var fgAfter = GetForegroundWindow(); uint fgPid; GetWindowThreadProcessId(fgAfter, out fgPid);
    if (fgAfter != fgBefore && fgPid == targetPid)
      result += "\nWARNING: the target app came to the foreground; the user's keystrokes now go to it";
    return result;
  }

  static string ViaUia(IUIAutomationElement el, string action, string value) {
    string done;
    switch (action) {
      case "click": done = Click(el); break;
      case "type": {
        var vp = Pattern<IUIAutomationValuePattern>(el, PValue);
        if (vp == null) throw new InvalidOperationException("element has no value to set");
        if (vp.CurrentIsReadOnly != 0) throw new InvalidOperationException("element is read-only");
        vp.SetValue(value ?? ""); done = "set value"; break;
      }
      case "check": done = SetChecked(el, true); break;
      case "uncheck": done = SetChecked(el, false); break;
      case "select": done = Select(el, value); break;
      case "expand":
      case "collapse": {
        var ep = Pattern<IUIAutomationExpandCollapsePattern>(el, PExpand);
        if (ep == null) throw new InvalidOperationException("element cannot expand or collapse");
        if (action == "expand") ep.Expand(); else ep.Collapse();
        done = action; break;
      }
      case "scroll": {
        var sp = Pattern<IUIAutomationScrollItemPattern>(el, PScrollItem);
        if (sp == null) throw new InvalidOperationException("element cannot be scrolled into view");
        sp.ScrollIntoView(); done = "scroll into view"; break;
      }
      case "focus": el.SetFocus(); done = "focus"; break;
      default: throw new ArgumentException("unknown action " + action);
    }
    return done;
  }
}
