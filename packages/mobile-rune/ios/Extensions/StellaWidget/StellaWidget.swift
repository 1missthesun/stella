import SwiftUI
import WidgetKit

/// The Home Screen widget, as in the React Native app 1.0.49 (its expo-widgets `StellaWidget`):
/// "Ask Stella" and the computer the phone uses, Connected or Asleep ("Tap to chat" without one).
/// A tap opens the app on the chat (`stella-rune://chat`, ui/native/home-widget.ts). The app keeps
/// the snapshot current and asks WidgetKit to reload (StellaRune/HomeWidget.swift).

struct StellaWidgetEntry: TimelineEntry {
  let date: Date
  let snapshot: HomeWidgetSnapshot
}

struct StellaWidgetProvider: TimelineProvider {
  func placeholder(in context: Context) -> StellaWidgetEntry {
    StellaWidgetEntry(date: Date(), snapshot: .unpaired)
  }

  func getSnapshot(in context: Context, completion: @escaping (StellaWidgetEntry) -> Void) {
    completion(StellaWidgetEntry(date: Date(), snapshot: HomeWidgetSnapshot.read()))
  }

  /// One entry; the app reloads the timeline whenever what it shows changes.
  func getTimeline(in context: Context, completion: @escaping (Timeline<StellaWidgetEntry>) -> Void) {
    completion(Timeline(entries: [StellaWidgetEntry(date: Date(), snapshot: HomeWidgetSnapshot.read())], policy: .never))
  }
}

private let chatURL = URL(string: "stella-rune://chat")!

struct StellaWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme
  let entry: StellaWidgetEntry

  private var accent: Color {
    colorScheme == .dark ? Color(red: 0x7A / 255, green: 0xB8 / 255, blue: 1) : Color(red: 0x0A / 255, green: 0x66 / 255, blue: 1)
  }

  var body: some View {
    Group {
      if family == .systemMedium {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text("Ask Stella").font(.system(size: 17, weight: .semibold))
            Text(entry.snapshot.status).font(.system(size: 13)).foregroundStyle(.secondary)
          }
          Spacer()
          Image(systemName: "bubble.left.fill").font(.system(size: 28)).foregroundStyle(accent)
        }
      } else {
        VStack(alignment: .leading, spacing: 0) {
          Image(systemName: "bubble.left.fill").font(.system(size: 22)).foregroundStyle(accent)
          Spacer()
          Text("Ask Stella").font(.system(size: 15, weight: .semibold))
          Text(entry.snapshot.status).font(.system(size: 12)).foregroundStyle(.secondary).padding(.top, 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .lineLimit(1)
    .minimumScaleFactor(0.8)
    .containerBackground(.fill.tertiary, for: .widget)
    .widgetURL(chatURL)
  }
}

@main
struct StellaWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: HomeWidgetSnapshot.kind, provider: StellaWidgetProvider()) { entry in
      StellaWidgetView(entry: entry)
    }
    .configurationDisplayName("Stella")
    .description("Ask Stella and see your computer at a glance.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}
