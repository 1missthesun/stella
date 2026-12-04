package com.stella.rune

import android.graphics.Rect
import android.os.Bundle
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.customview.widget.ExploreByTouchHelper
import org.json.JSONObject

/**
 * TalkBack (and Switch Access, Voice Access, UI Automator) inside what Rune draws: the engine's
 * accessibility tree (engine/src/mobile/a11y.rs), flattened into the list a reader moves
 * through, as virtual views of `RuneView`. The app's text fields are real `EditText`s and speak
 * for themselves; each is ordered after the element before it. The counterpart of
 * ios/StellaRune/Accessibility.swift.
 */
class RuneAccessibility(private val view: RuneView) : ExploreByTouchHelper(view) {
  private class Item(val vid: Int, val json: JSONObject) {
    val id = json.optLong("id")
    val kind: String = json.optString("kind")
    val label: String? = json.optString("label").ifEmpty { null }
    val value: String? = json.optString("value").ifEmpty { null }
    val frame = json.optJSONArray("frame")?.let { a -> FloatArray(4) { a.optDouble(it, 0.0).toFloat() } } ?: FloatArray(4)
    fun has(action: String): Boolean {
      val a = json.optJSONArray("actions") ?: return false
      for (i in 0 until a.length()) if (a.optString(i) == action) return true
      return false
    }
  }

  private val manager = view.context.getSystemService(AccessibilityManager::class.java)
  private var items: List<Item> = emptyList()
  private val byVid = HashMap<Int, Item>()
  /** Engine ids keep their virtual id while they last, so a reader's place survives updates. */
  private val vids = HashMap<Long, Int>()
  private var nextVid = 1
  private var screen = ""
  private var active = false
  private var refreshing = false
  private val refresh = Runnable { refreshing = false; read() }
  private val density get() = view.resources.displayMetrics.density
  private val stateListener = AccessibilityManager.AccessibilityStateChangeListener { sync() }
  private val touchListener = AccessibilityManager.TouchExplorationStateChangeListener { sync() }
  private var listenersRegistered = false
  private val lastFieldAfter = java.util.WeakHashMap<View, Int>()

  /** Registers system listeners when the view attaches (and re-registers on same-view reattach). */
  fun attach() {
    if (!listenersRegistered) {
      manager?.addAccessibilityStateChangeListener(stateListener)
      manager?.addTouchExplorationStateChangeListener(touchListener)
      listenersRegistered = true
    }
    sync()
  }

  /** Unregisters system listeners when the view detaches so recreated activities never leak. */
  fun detach() {
    if (listenersRegistered) {
      manager?.removeAccessibilityStateChangeListener(stateListener)
      manager?.removeTouchExplorationStateChangeListener(touchListener)
      listenersRegistered = false
    }
    view.removeCallbacks(refresh)
    refreshing = false
    lastFieldAfter.clear()
  }

  /** Starts or stops the engine's tree with the system's accessibility services. */
  fun sync() {
    val on = manager?.isEnabled == true
    if (on == active) return
    val h = view.host
    if (h == 0L) return
    active = on
    Engine.nativeA11yActive(h, on)
    if (on) read() else items = emptyList()
  }

  /** The engine's tree changed (`a11yDirty`): read it again, a few frames at most behind. */
  fun dirty() {
    if (!active) sync()
    if (!active || refreshing) return
    refreshing = true
    view.postDelayed(refresh, 50)
  }

  private fun read() {
    val h = view.host
    if (h == 0L || !active) return
    val o = try { JSONObject(String(Engine.nativeA11yElements(h), Charsets.UTF_8)) } catch (_: Throwable) { return }
    val list = o.optJSONArray("items") ?: return
    val seen = HashSet<Long>()
    val next = ArrayList<Item>(list.length())
    byVid.clear()
    for (i in 0 until list.length()) {
      val j = list.optJSONObject(i) ?: continue
      val id = j.optLong("id")
      seen.add(id)
      val vid = vids.getOrPut(id) { nextVid++ }
      val item = Item(vid, j)
      next.add(item)
      byVid[vid] = item
    }
    vids.keys.retainAll(seen)
    items = next
    orderFields()
    val s = o.optString("screen")
    if (s != screen) {
      screen = s
      view.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
    }
    invalidateRoot()
  }

  /** Each native field read where it sits: after the element before it. */
  private fun orderFields() {
    var before = HOST_ID
    for (item in items) {
      if (item.kind == "field") {
        val field = NativeFields.view(item.json.optInt("native")) ?: continue
        val after = before
        if (lastFieldAfter[field] != after) {
          lastFieldAfter[field] = after
          ViewCompat.setAccessibilityDelegate(field, object : androidx.core.view.AccessibilityDelegateCompat() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
              super.onInitializeAccessibilityNodeInfo(host, info)
              if (after != HOST_ID) info.unwrap().setTraversalAfter(view, after)
            }
          })
        }
      } else {
        before = item.vid
      }
    }
  }

  /** The click TalkBack's double tap sends, on the element labelled `label` (dev builds' DebugDriver). */
  fun press(label: String): Boolean {
    val item = items.lastOrNull { it.label == label && it.kind != "field" } ?: return false
    return getAccessibilityNodeProvider(view)?.performAction(item.vid, AccessibilityNodeInfo.ACTION_CLICK, null) == true
  }

  override fun getVirtualViewAt(x: Float, y: Float): Int {
    if (!active) sync()
    val px = x / density
    val py = y / density
    var best: Item? = null
    var area = Float.MAX_VALUE
    for (item in items) {
      if (item.kind == "field" || item.json.optBoolean("offscreen")) continue
      val f = item.frame
      if (px >= f[0] && py >= f[1] && px < f[0] + f[2] && py < f[1] + f[3] && f[2] * f[3] < area) {
        best = item
        area = f[2] * f[3]
      }
    }
    return best?.vid ?: INVALID_ID
  }

  override fun getVisibleVirtualViews(out: MutableList<Int>) {
    if (!active) sync()
    for (item in items) if (item.kind != "field") out.add(item.vid)
  }

  override fun onPopulateNodeForVirtualView(vid: Int, node: AccessibilityNodeInfoCompat) {
    val item = byVid[vid]
    if (item == null) {
      // Gone since the reader asked: an empty node it drops.
      node.contentDescription = ""
      node.setBoundsInParent(Rect(0, 0, 1, 1))
      return
    }
    val d = density
    val f = item.frame
    node.setBoundsInParent(Rect((f[0] * d).toInt(), (f[1] * d).toInt(), ((f[0] + f[2]) * d).toInt(), ((f[1] + f[3]) * d).toInt()))
    node.className = when (item.kind) {
      "button", "tab" -> "android.widget.Button"
      "toggle" -> if (item.json.optString("checked") == "mixed") "android.widget.CheckBox" else "android.widget.Switch"
      "adjustable" -> "android.widget.SeekBar"
      "image" -> "android.widget.ImageView"
      "input" -> "android.widget.EditText"
      else -> "android.widget.TextView"
    }
    if (item.kind == "input") {
      node.text = item.value ?: ""
      node.hintText = item.label
      node.isEditable = true
    } else if (item.kind == "text" || item.kind == "heading" || item.kind == "link") {
      node.text = item.label ?: item.value
    } else {
      node.contentDescription = listOfNotNull(item.label, item.value).joinToString(", ").ifEmpty { item.kind }
    }
    if (item.kind == "link") node.roleDescription = "link"
    if (item.kind == "tab") node.roleDescription = "tab"
    item.json.optString("hint").ifEmpty { null }?.let { node.tooltipText = it }
    node.isHeading = item.kind == "heading"
    node.isEnabled = !item.json.optBoolean("disabled")
    node.isSelected = item.json.optBoolean("selected")
    if (item.json.has("checked")) {
      node.isCheckable = true
      node.isChecked = item.json.opt("checked") == true
    }
    if (item.json.has("expanded")) {
      node.addAction(if (item.json.optBoolean("expanded")) AccessibilityActionCompat.ACTION_COLLAPSE else AccessibilityActionCompat.ACTION_EXPAND)
    }
    node.isVisibleToUser = !item.json.optBoolean("offscreen")
    node.isFocusable = true
    node.isScreenReaderFocusable = true
    val presses = item.has("press") || item.kind in setOf("button", "link", "tab", "toggle", "input")
    if (presses && node.isEnabled) {
      node.isClickable = true
      node.addAction(AccessibilityActionCompat.ACTION_CLICK)
      // Press and hold (a message's menu): TalkBack's double tap and hold.
      node.isLongClickable = true
      node.addAction(AccessibilityActionCompat.ACTION_LONG_CLICK)
    }
    if (item.kind == "adjustable") {
      if (item.has("increment")) node.addAction(AccessibilityActionCompat.ACTION_SCROLL_FORWARD)
      if (item.has("decrement")) node.addAction(AccessibilityActionCompat.ACTION_SCROLL_BACKWARD)
    }
    if (item.json.optBoolean("offscreen")) node.addAction(AccessibilityActionCompat.ACTION_SHOW_ON_SCREEN)
  }

  override fun onPerformActionForVirtualView(vid: Int, action: Int, arguments: Bundle?): Boolean {
    val item = byVid[vid] ?: return false
    val h = view.host
    if (h == 0L) return false
    val done = when (action) {
      AccessibilityNodeInfo.ACTION_CLICK, AccessibilityNodeInfo.ACTION_EXPAND, AccessibilityNodeInfo.ACTION_COLLAPSE ->
        Engine.nativeA11yAction(h, item.id, 0) || tap(item)
      AccessibilityNodeInfo.ACTION_LONG_CLICK -> hold(item)
      AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> Engine.nativeA11yAction(h, item.id, if (item.kind == "adjustable") 1 else 4)
      AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> Engine.nativeA11yAction(h, item.id, if (item.kind == "adjustable") 2 else 5)
      android.R.id.accessibilityActionShowOnScreen -> Engine.nativeA11yAction(h, item.id, 3)
      else -> false
    }
    if (done) {
      view.wake()
      if (action == AccessibilityNodeInfo.ACTION_CLICK) sendEventForVirtualView(vid, android.view.accessibility.AccessibilityEvent.TYPE_VIEW_CLICKED)
    }
    return done
  }

  /** What a finger would do: a tap in the item's middle, for one whose handler the tree can't reach. */
  private fun tap(item: Item): Boolean {
    val f = item.frame
    if (f[2] <= 0f || f[3] <= 0f) return false
    val x = f[0] + f[2] / 2
    val y = f[1] + f[3] / 2
    view.inject(TAP_ID, 0, x, y)
    view.inject(TAP_ID, 2, x, y)
    return true
  }

  /**
   * The lists Rune draws aren't nodes of their own, so the view scrolls for them: a reader's
   * scroll forward brings the first element below the screen into view, back the last above it.
   */
  override fun onPopulateNodeForHost(node: AccessibilityNodeInfoCompat) {
    if (items.any { it.json.optBoolean("offscreen") }) {
      node.isScrollable = true
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_FORWARD)
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_BACKWARD)
    }
  }

  fun scroll(forward: Boolean): Boolean {
    val h = view.host
    if (h == 0L) return false
    val shown = items.filter { !it.json.optBoolean("offscreen") && it.kind != "field" }
    val top = shown.minOfOrNull { it.frame[1] } ?: 0f
    val bottom = shown.maxOfOrNull { it.frame[1] + it.frame[3] } ?: 0f
    val off = items.filter { it.json.optBoolean("offscreen") }
    val target = if (forward) off.filter { it.frame[1] >= bottom - 1 }.minByOrNull { it.frame[1] } else off.filter { it.frame[1] + it.frame[3] <= top + 1 }.maxByOrNull { it.frame[1] }
    val done = target != null && Engine.nativeA11yAction(h, target.id, 3)
    if (done) view.wake()
    return done
  }

  /** A finger held on the item's middle, as long as a press and hold takes. */
  private fun hold(item: Item): Boolean {
    val f = item.frame
    if (f[2] <= 0f || f[3] <= 0f) return false
    val x = f[0] + f[2] / 2
    val y = f[1] + f[3] / 2
    view.inject(TAP_ID, 0, x, y)
    view.postDelayed({ view.inject(TAP_ID, 2, x, y) }, 900)
    return true
  }

  companion object {
    private const val TAP_ID = 9_000_001L
  }
}
