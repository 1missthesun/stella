package com.stella.rune

import android.app.Activity
import android.app.AlertDialog
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.Menu
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

/**
 * The engine's `menu.popup` (a message's long-press menu, and every other context menu the shared
 * UI opens) as Android's own pop-up menu at the press point, or beside the button it opens from
 * (`rect`). With `sheet` it is a question (phoneSheet, phoneAlert) as Android's own dialog. The
 * picked item's id, or null when the menu is dismissed, goes back to TS as the command's reply, as
 * a desktop menu's pick does.
 */
object Menus {
  /** The sheet or alert on screen: a new one closes it unpicked. */
  private var shown: AlertDialog? = null

  private fun destructiveColor(): Int = if (App.uiDark) 0xFFFF6B6B.toInt() else 0xFFD93025.toInt()

  fun handle(m: JSONObject): Boolean {
    if (m.optString("cmd") != "menu.popup") return false
    val rid = if (m.has("rid") && !m.isNull("rid")) m.optLong("rid") else null
    val a = App.activity
    val root = NativeFields.container
    val items = m.optJSONArray("items") ?: JSONArray()
    val sheet = m.optJSONObject("sheet")
    if (a != null && sheet != null) {
      presentSheet(a, sheet, items, rid)
      return true
    }
    if (a == null || root == null || items.length() == 0) {
      Pickers.reply(rid, null)
      return true
    }
    val d = a.resources.displayMetrics.density
    // `rect` (dp): the button the menu opens from (phoneMenu, packages/mobile's NativeMenu). The
    // menu sits beside it, below or above as it fits, on the button's side of the screen.
    // Otherwise a one-pixel view at the press point (`x`, `y`) for the menu to drop from.
    val rect = m.optJSONArray("rect")?.takeIf { it.length() == 4 }
    val left: Float
    val top: Float
    val w: Int
    val h: Int
    if (rect != null) {
      left = rect.optDouble(0).toFloat() * d
      top = rect.optDouble(1).toFloat() * d
      w = maxOf(1, (rect.optDouble(2).toFloat() * d).toInt())
      h = maxOf(1, (rect.optDouble(3).toFloat() * d).toInt())
    } else {
      left = m.optDouble("x", 0.0).toFloat() * d
      top = m.optDouble("y", 0.0).toFloat() * d
      w = 1
      h = 1
    }
    val anchor = View(a)
    root.addView(anchor, FrameLayout.LayoutParams(w, h).apply {
      leftMargin = left.toInt().coerceIn(0, maxOf(0, root.width - w))
      topMargin = top.toInt().coerceIn(0, maxOf(0, root.height - h))
    })
    val endSide = rect != null && left + w / 2f > root.width / 2f
    val theme = if (App.uiDark) android.R.style.Theme_DeviceDefault else android.R.style.Theme_DeviceDefault_Light
    val popup = PopupMenu(ContextThemeWrapper(a, theme), anchor, if (endSide) Gravity.END else Gravity.NO_GRAVITY)
    val ids = HashMap<Int, String>()
    fill(popup.menu, items, ids)
    popup.menu.setGroupDividerEnabled(true)
    var answered = false
    var openingSubmenu = false
    fun answer(id: String?) {
      if (answered) return
      answered = true
      Pickers.reply(rid, id)
    }
    popup.setOnMenuItemClickListener { item ->
      if (item.hasSubMenu()) {
        openingSubmenu = true
        false
      } else {
        answer(ids[item.itemId])
        true
      }
    }
    popup.setOnDismissListener {
      root.removeView(anchor)
      if (openingSubmenu) openingSubmenu = false else answer(null)
    }
    App.haptic(if (rect != null) "light" else "medium")
    popup.show()
    return true
  }

  /**
   * `sheet` on a `menu.popup`: packages/mobile's ActionSheetIOS and Alert.alert as Android's own
   * dialog: the title, the message, the items (the destructive one in red) and Cancel, which
   * answers null as dismissing does. An alert with one or two items has them as the dialog's
   * buttons; a sheet, or an alert with more, lists them under the message.
   */
  private fun presentSheet(a: Activity, sheet: JSONObject, items: JSONArray, rid: Long?) {
    shown?.dismiss()
    fun str(key: String): String? = if (sheet.has(key) && !sheet.isNull(key)) sheet.optString(key).takeIf { it.isNotEmpty() } else null
    val title = str("title")
    val message = str("message")
    val cancel = str("cancel") ?: a.getString(android.R.string.cancel)
    val destructive = str("destructive")
    val alert = sheet.optBoolean("alert", false)
    val actions = (0 until items.length()).mapNotNull { i ->
      val it = items.optJSONObject(i) ?: return@mapNotNull null
      if (it.optString("type") == "separator" || (it.has("visible") && !it.optBoolean("visible", true))) null else it
    }
    var answered = false
    fun answer(id: String?) {
      if (answered) return
      answered = true
      Pickers.reply(rid, id)
    }
    val red = destructiveColor()
    val ctx = ContextThemeWrapper(a, if (App.uiDark) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
    val builder = AlertDialog.Builder(ctx)
    if (title != null) builder.setTitle(title)
    val asButtons = actions.isEmpty() || (alert && actions.size <= 2)
    if (asButtons) {
      if (message != null) builder.setMessage(message)
      // The last item is the main one (Android's positive button); a second sits beside Cancel.
      actions.lastOrNull()?.let { act -> builder.setPositiveButton(act.optString("label")) { _, _ -> answer(act.optString("id")) } }
      if (actions.size == 2) actions[0].let { act -> builder.setNeutralButton(act.optString("label")) { _, _ -> answer(act.optString("id")) } }
      // An alert with nothing to pick has only its dismiss button (phoneAlert's "OK").
      if (actions.isEmpty()) builder.setPositiveButton(cancel) { _, _ -> answer(null) } else builder.setNegativeButton(cancel) { _, _ -> answer(null) }
    } else {
      val d = a.resources.displayMetrics.density
      val col = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, (if (message == null && title != null) 0 else 8 * d).toInt(), 0, 0)
      }
      if (message != null) {
        col.addView(TextView(ctx).apply {
          text = message
          setTextAppearance(android.R.style.TextAppearance_DeviceDefault_Small)
          alpha = 0.75f
          setPadding((24 * d).toInt(), (if (title != null) 0f else 12 * d).toInt(), (24 * d).toInt(), (8 * d).toInt())
        })
      }
      val ripple = TypedValue().also { ctx.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true) }.resourceId
      for (act in actions) {
        val id = act.optString("id")
        val enabled = act.optBoolean("enabled", true)
        col.addView(TextView(ctx).apply {
          text = act.optString("label")
          setTextAppearance(android.R.style.TextAppearance_DeviceDefault_Medium)
          if (destructive != null && id == destructive) setTextColor(red)
          minHeight = (52 * d).toInt()
          gravity = Gravity.CENTER_VERTICAL
          setPadding((24 * d).toInt(), 0, (24 * d).toInt(), 0)
          isEnabled = enabled
          alpha = if (enabled) 1f else 0.4f
          if (ripple != 0) setBackgroundResource(ripple)
          setOnClickListener {
            answer(id)
            shown?.dismiss()
          }
        })
      }
      builder.setView(ScrollView(ctx).apply { addView(col) })
      builder.setNegativeButton(cancel) { _, _ -> answer(null) }
    }
    val dialog = builder.create()
    dialog.setOwnerActivity(a)
    dialog.setOnDismissListener {
      if (shown === dialog) shown = null
      answer(null)
    }
    shown = dialog
    App.haptic("light")
    dialog.show()
    if (asButtons && actions.isNotEmpty()) {
      val main = actions.last()
      dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.let { b ->
        if (destructive != null && main.optString("id") == destructive) b.setTextColor(red)
        b.isEnabled = main.optBoolean("enabled", true)
      }
      if (actions.size == 2) {
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL)?.let { b ->
          if (destructive != null && actions[0].optString("id") == destructive) b.setTextColor(red)
          b.isEnabled = actions[0].optBoolean("enabled", true)
        }
      }
    }
  }

  /** The Electron-style template (`{id, label, enabled, type, checked, submenu}`), a group per run between separators. */
  private fun fill(menu: Menu, items: JSONArray, ids: HashMap<Int, String>) {
    var group = 0
    var order = 0
    for (i in 0 until items.length()) {
      val it = items.optJSONObject(i) ?: continue
      val type = it.optString("type")
      if (type == "separator") {
        group++
        continue
      }
      if (it.has("visible") && !it.optBoolean("visible", true)) continue
      val label = it.optString("label")
      val sub = it.optJSONArray("submenu")
      if (type == "submenu" || sub != null) {
        val s = menu.addSubMenu(group, Menu.NONE, order++, label)
        s.item.isEnabled = it.optBoolean("enabled", true)
        fill(s, sub ?: JSONArray(), ids)
        continue
      }
      val itemId = ids.size + 1
      ids[itemId] = it.optString("id")
      // A destructive item (phoneMenu's `destructive`) in red, as iOS draws it.
      val title: CharSequence = if (it.optBoolean("destructive", false)) {
        SpannableString(label).apply { setSpan(ForegroundColorSpan(destructiveColor()), 0, length, 0) }
      } else label
      val item = menu.add(group, itemId, order++, title)
      item.isEnabled = it.optBoolean("enabled", true)
      if (type == "checkbox" || type == "radio") {
        item.isCheckable = true
        item.isChecked = it.optBoolean("checked", false)
      } else if (it.has("selected")) {
        // phoneMenu's choices (packages/mobile's NativeMenu checks the chosen one): a run of them
        // is one single-choice group, Android's radio items, the chosen one on.
        // Only the chosen one is set: setting an exclusive item's check at all (even off) chooses it.
        menu.setGroupCheckable(group, true, true)
        if (it.optBoolean("selected", false)) item.isChecked = true
      }
    }
  }
}
