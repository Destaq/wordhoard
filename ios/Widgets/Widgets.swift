import AppIntents
import SwiftUI
import WidgetKit

// The widgets for the Home Screen, the Lock Screen and StandBy. They read one
// small file and know nothing else about the journal.
@main
struct WordhoardWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        MoonWidget()
        WeekWidget()
        YearWidget()
        ShelfWidget()
        BadgesWidget()
        BookWidget()
        IdeaWidget()
    }
}

/// What a tap opens. SceneDelegate knows the same names.
private func address(_ page: String) -> URL? { URL(string: "wordhoard://\(page)") }

struct DayEntry: TimelineEntry {
    let date: Date, today: Today
    var opens = Destination.today
}

/// The file. The gallery shows something invented until there is enough to see.
private struct Source {
    private static var sample: TodayFile {
        typealias Badge = TodayFile.Badges.Badge
        let counts: [Int] = [812, 0, 391, 1204, 760, 90, 2210, 755, 803, 0, 640, 980, 1500, 770]
        var year: [Int] = (0..<TodayFile.yearLength).map { (i: Int) -> Int in
            let words: Int = counts[(i * 5 + i / 9) % counts.count], share: Int = 100 + i % 50
            return words * share / 130
        }
        // The days of the streak.
        year.replaceSubrange((year.count - 12)..., with: [812, 760, 1204, 905, 755, 803, 1510, 770, 980, 840, 1325, 790])
        let earned: [Badge] = [Badge(id: 3, name: "Swallow"), Badge(id: 50, name: "Workhorse"), Badge(id: 9, name: "Night owl"), Badge(id: 26, name: "Forget-me-not"), Badge(id: 15, name: "Full moon"),
                               Badge(id: 2, name: "Robin"), Badge(id: 5, name: "Still as a fox"), Badge(id: 29, name: "Sapling"), Badge(id: 51, name: "Deep focus")]
        let day = Date.now.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
        var file = TodayFile(day: day, words: 412, goal: 750, met: false, streak: 12, days: "0122202221222021222112222222222222", nextGoal: 750)
        file.year = year
        file.book = TodayFile.Book(title: "The Glass Orchard", words: 48_210, goal: 80_000)
        file.badges = TodayFile.Badges(earned: earned, count: 23, total: 68, next: Badge(id: 4, name: "Kingfisher"), progress: 0.86, left: "12 of 14 days")
        return file
    }
    let file: TodayFile?
    /// The file is there, and can be read once the device has been unlocked after a restart.
    let soon: Bool
    init(gallery: Bool = false) {
        let url = TodayFile.url(), read = url.flatMap { try? TodayFile.read($0) }
        file = gallery ? Self.shown(read) : read
        soon = read == nil && url.map { FileManager.default.fileExists(atPath: $0.path) } == true
    }
    static let invented = Today(sample, on: .now)
    private static func shown(_ file: TodayFile?) -> TodayFile {
        guard var file, let year = file.year, year.count(where: { $0 > 0 }) >= 14 else {
            var some = sample
            if let file { some.paper = file.paper }
            return some
        }
        file.book = file.book ?? sample.book
        return file
    }
    /// Asked again every midnight, for writers who travel. If iOS is late, the
    /// entries for the days after are there already.
    func timeline(days: Int, opens: Destination = .today) -> Timeline<DayEntry> {
        let moments = Today.moments(from: .now)
        return Timeline(entries: moments.prefix(days).map { DayEntry(date: $0, today: Today(file, on: $0), opens: opens) }, policy: .after(soon ? .now + 15 * 60 : moments[1]))
    }
}

// ---- Today's words

enum Destination: String, AppEnum {
    case today, manuscript
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Page"
    static let caseDisplayRepresentations: [Destination: DisplayRepresentation] = [.today: "Today’s page", .manuscript: "Latest manuscript"]
}
struct TodayOptions: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Today’s words"
    @Parameter(title: "Tap to open", default: .today) var opens: Destination
}
struct TodayProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> DayEntry { DayEntry(date: .now, today: Source.invented) }
    func snapshot(for options: TodayOptions, in context: Context) async -> DayEntry {
        DayEntry(date: .now, today: Today(Source(gallery: context.isPreview).file, on: .now), opens: options.opens)
    }
    func timeline(for options: TodayOptions, in context: Context) async -> Timeline<DayEntry> { Source().timeline(days: 40, opens: options.opens) }
}
struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "today", intent: TodayOptions.self, provider: TodayProvider()) { entry in
            Papered(today: entry.today, opens: entry.opens.rawValue) { look in TodayFace(today: entry.today, size: size(look.family), paper: look.paper) }
        }
        .configurationDisplayName("Today’s words")
        .description("Your words, your goal and your streak.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
    private func size(_ family: WidgetFamily) -> TodayFace.Size {
        switch family {
        case .systemMedium: .medium
        case .systemLarge: .large
        case .accessoryCircular: .circle
        case .accessoryRectangular: .lines
        case .accessoryInline: .line
        default: .small
        }
    }
}

// ---- The others

/// Most of them change by themselves only at midnight.
struct DayProvider: TimelineProvider {
    /// How many days ahead. iOS keeps a drawing of each.
    var days = 8
    func placeholder(in context: Context) -> DayEntry { DayEntry(date: .now, today: Source.invented) }
    func getSnapshot(in context: Context, completion: @escaping (DayEntry) -> Void) {
        completion(DayEntry(date: .now, today: Today(Source(gallery: context.isPreview).file, on: .now)))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<DayEntry>) -> Void) { completion(Source().timeline(days: days)) }
}

struct Look {
    let family: WidgetFamily, paper: Paper
    /// One color, chosen by iOS.
    let plain: Bool
    /// Not in StandBy, where the widget lies on black.
    let hasPaper: Bool
}
/// A widget on the paper from Settings, or on a picture of its own.
struct Papered<Face: View>: View {
    let today: Today, opens: String
    var picture: ((Look) -> AnyView)?
    @ViewBuilder let face: (Look) -> Face
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.colorScheme) private var scheme
    @Environment(\.showsWidgetContainerBackground) private var hasPaper

    var body: some View {
        let plain = mode != .fullColor, paper: Paper = plain ? .glass : .chosen(today.paper, dark: scheme == .dark || !hasPaper)
        let look = Look(family: family, paper: paper, plain: plain, hasPaper: hasPaper && !plain)
        face(look)
            .containerBackground(for: .widget) { if look.hasPaper, let picture { picture(look) } else { paper.paper } }
            .widgetURL(address(opens))
    }
}

struct MoonWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "moon", provider: DayProvider()) { entry in
            Papered(today: entry.today, opens: "today", picture: { AnyView(Sky(today: entry.today, wide: $0.family == .systemMedium)) }) { look in
                if look.family == .accessoryCircular { MoonCircle(today: entry.today) }
                else { MoonFace(today: entry.today, sky: look.hasPaper, plain: look.plain) }
            }
        }
        .configurationDisplayName("Moon")
        .description("It fills up as you write. Your streak adds the stars.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular])
    }
}
struct WeekWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "week", provider: DayProvider()) { entry in
            Papered(today: entry.today, opens: "stats") { look in
                WeekFace(today: entry.today, size: look.family == .systemMedium ? .medium : look.family == .accessoryRectangular ? .lines : .small, paper: look.paper)
            }
        }
        .configurationDisplayName("Last 7 days")
        .description("Your words, day by day.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}
struct YearWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "year", provider: DayProvider(days: 3)) { entry in
            Papered(today: entry.today, opens: "stats") { YearFace(today: entry.today, large: $0.family == .systemLarge, paper: $0.paper) }
        }
        .configurationDisplayName("Calendar")
        .description("A square for every day. The more you wrote, the stronger its color.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}
struct ShelfWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "shelf", provider: DayProvider(days: 3)) { entry in
            Papered(today: entry.today, opens: "stats") { ShelfFace(today: entry.today, large: $0.family == .systemLarge, paper: $0.paper, plain: $0.plain) }
        }
        .configurationDisplayName("Bookshelf")
        .description("A book for every month. The more you write, the taller it gets.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}
struct BadgesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "badges", provider: DayProvider(days: 1)) { entry in
            Papered(today: entry.today, opens: "badges") { BadgesFace(badges: entry.today.badges, size: $0.family == .systemLarge ? .large : $0.family == .systemMedium ? .medium : .small, paper: $0.paper) }
        }
        .configurationDisplayName("Badges")
        .description("The latest ones you’ve earned.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
struct BookWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "book", provider: DayProvider(days: 1)) { entry in
            Papered(today: entry.today, opens: "manuscript", picture: { AnyView($0.family == .systemSmall ? AnyView(Cover(cloth: BookFace.cloth(entry.today.book))) : AnyView($0.paper.paper)) }) {
                BookFace(book: entry.today.book, medium: $0.family == .systemMedium, paper: $0.paper, plain: $0.plain)
            }
        }
        .configurationDisplayName("Manuscript")
        .description("The one you’re working on. Tap it to go on writing.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// ---- Ideas

enum Topic: String, AppEnum {
    case any = "Any", scenes = "Scenes", characters = "Characters", dialogue = "Dialogue", places = "Places", craft = "Craft", journal = "Journal"
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Topic"
    static let caseDisplayRepresentations: [Topic: DisplayRepresentation] = [.any: "Everything", .scenes: "Scenes", .characters: "Characters", .dialogue: "Dialogue", .places: "Places", .craft: "Craft", .journal: "Journal"]
}
struct IdeaOptions: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Writing idea"
    @Parameter(title: "Topic", default: .any) var topic: Topic
}
/// The button. iOS draws the widget again when this is done.
struct AnotherIdea: AppIntent {
    static let title: LocalizedStringResource = "Another idea"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult {
        try? Ideas.turn()
        return .result()
    }
}
struct IdeaEntry: TimelineEntry { let date: Date, today: Today, idea: Idea }
struct IdeaProvider: AppIntentTimelineProvider {
    private static let ideas = Ideas.all()
    private func entry(_ date: Date, _ options: IdeaOptions, _ family: WidgetFamily, _ file: TodayFile?, _ turns: Int) -> IdeaEntry {
        let limit = family == .accessoryRectangular ? 80 : family == .systemSmall ? 90 : nil
        return IdeaEntry(date: date, today: Today(file, on: date), idea: Ideas.pick(Self.ideas, topic: options.topic == .any ? nil : options.topic.rawValue, limit: limit, on: date, turns: turns))
    }
    func placeholder(in context: Context) -> IdeaEntry { entry(.now, IdeaOptions(), context.family, nil, 0) }
    func snapshot(for options: IdeaOptions, in context: Context) async -> IdeaEntry { entry(.now, options, context.family, Source().file, Ideas.turns()) }
    func timeline(for options: IdeaOptions, in context: Context) async -> Timeline<IdeaEntry> {
        let source = Source(), file = source.file, turns = Ideas.turns(), moments = Today.moments(from: .now)
        return Timeline(entries: moments.prefix(8).map { entry($0, options, context.family, file, turns) }, policy: .after(source.soon ? .now + 15 * 60 : moments[1]))
    }
}
struct IdeaWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "idea", intent: IdeaOptions.self, provider: IdeaProvider()) { entry in
            Papered(today: entry.today, opens: "idea/\(entry.idea.id)", picture: { _ in AnyView(IdeaFace<EmptyView>.ground) }) { look in
                IdeaFace(idea: entry.idea, size: look.family == .accessoryRectangular ? .lines : look.family == .systemLarge ? .large : look.family == .systemMedium ? .medium : .small, plain: look.plain) {
                    Button(intent: AnotherIdea()) { Shuffle() }.buttonStyle(.plain).accessibilityLabel("Another idea")
                }
            }
        }
        .configurationDisplayName("Writing idea")
        .description("A new one every day. Tap it to start writing.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}
