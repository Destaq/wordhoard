import SwiftUI
import WidgetKit

// How the widgets look: Wordhoard's paper, greens, typefaces and the squares of
// its calendar. The numbers are in TodayFile.swift.

/// The colors of public/style.css.
struct Paper: Equatable {
    var paper, ink, muted, line, faint, accent, soft, mid, level, button, tick: Color

    static let day = Paper(paper: .hex(0xfffefa), ink: .hex(0x252924), muted: .hex(0x686e66), line: .hex(0xe4e6df), faint: .hex(0xf6f7f3),
                           accent: .hex(0x236e50), soft: .hex(0xe6f3eb), mid: .hex(0xb3daca), level: .hex(0xb3daca), button: .hex(0x256b50), tick: .white)
    static let cream = Paper(paper: .hex(0xf8eed9), ink: .hex(0x3b3025), muted: .hex(0x756450), line: .hex(0xded0b5), faint: .hex(0xf0e2c6),
                             accent: .hex(0x45603a), soft: .hex(0xe7e9ca), mid: .hex(0xb3daca), level: .hex(0xc5d9b4), button: .hex(0x256b50), tick: .white)
    static let night = Paper(paper: .hex(0x1c211f), ink: .hex(0xf3f1e8), muted: .hex(0xacb6b0), line: .hex(0x383e3b), faint: .hex(0x252c29),
                             accent: .hex(0x84d6aa), soft: .hex(0x2a4338), mid: .hex(0x569e82), level: .hex(0x3c6a56), button: .hex(0x256b50), tick: .white)
    // Where iOS brings the color, only light and dark count. The check is cut out.
    static let glass = Paper(paper: .clear, ink: .primary, muted: .primary.opacity(0.7), line: .primary.opacity(0.28), faint: .primary.opacity(0.07),
                             accent: .primary, soft: .primary.opacity(0.16), mid: .primary.opacity(0.4), level: .primary.opacity(0.3), button: .primary, tick: .clear)

    static func chosen(_ name: String, dark: Bool) -> Paper { dark || name == "night" ? night : name == "cream" ? cream : day }
}
private extension Color {
    static func hex(_ rgb: UInt32) -> Color {
        Color(.sRGB, red: Double(rgb >> 16 & 255) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}
/// The family of public/fonts/dm-sans-latin-wght-normal.woff2, as it calls itself.
let sansName = "DM Sans 9pt"
extension Font {
    static func sans(_ size: CGFloat, _ weight: Font.Weight = .medium) -> Font { .custom(sansName, size: size, relativeTo: .footnote).weight(weight) }
}

/// The check of the calendar, from public/icons.svg.
struct Tick: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 24, x = rect.midX - 12 * s, y = rect.midY - 12 * s
        return Path { p in
            p.move(to: CGPoint(x: x + 20 * s, y: y + 6 * s))
            p.addLine(to: CGPoint(x: x + 9 * s, y: y + 17 * s))
            p.addLine(to: CGPoint(x: x + 4 * s, y: y + 12 * s))
        }
    }
    static func stroke(_ side: CGFloat) -> StrokeStyle { StrokeStyle(lineWidth: side * 3.2 / 24, lineCap: .round, lineJoin: .round) }
}

/// One day of the calendar. Today's fills up from the bottom.
struct DaySquare: View {
    let mark: TodayFile.Mark?, number: Int, side: CGFloat, paper: Paper
    var level: Double?

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: side * 0.18) }
    var body: some View {
        Group {
            if mark == .met { done.widgetGreen() }
            else {
                ZStack(alignment: .bottom) {
                    if level != nil { shape.fill(paper.faint) } else if let mark { shape.fill(mark == .some ? paper.soft : paper.faint) }
                    if let level, level > 0 {
                        Rectangle().fill(paper.level).frame(height: max(side * 0.08, side * level)).widgetGreen()
                    }
                    shape.strokeBorder(level != nil ? paper.accent : mark == .some ? paper.mid : paper.line, lineWidth: level != nil ? max(1.5, side * 0.05) : 1)
                }
                .clipShape(shape)
                .overlay {
                    Text(String(number)).font(.custom(sansName, fixedSize: side * 0.42).weight(level != nil ? .bold : .medium)).monospacedDigit()
                        .foregroundStyle(level != nil ? paper.ink : mark == .some ? paper.accent : paper.muted)
                        .opacity(mark == nil && level == nil ? 0.63 : 1)
                }
            }
        }
        .frame(width: side, height: side)
    }
    @ViewBuilder private var done: some View {
        let tick = side * 0.58, square = CGRect(x: 0, y: 0, width: side, height: side)
        if paper.tick == .clear {
            Path(roundedRect: square, cornerRadius: side * 0.18)
                .subtracting(Tick().path(in: square.insetBy(dx: (side - tick) / 2, dy: (side - tick) / 2)).strokedPath(Tick.stroke(tick)))
                .fill(paper.button)
        } else {
            shape.fill(paper.button).overlay { Tick().stroke(paper.tick, style: Tick.stroke(tick)).frame(width: tick, height: tick) }
        }
    }
}

/// The squares under the letters of their weekdays. The last one is today.
struct DayRows: View {
    let today: Today, rows: Int, side: CGFloat, gap: CGFloat, paper: Paper
    var width: CGFloat? // Of the whole row, if the squares alone don’t fill it.
    private var across: CGFloat { width.map { ($0 - side * 7) / 6 } ?? gap }

    var body: some View {
        let count = rows * 7, calendar = Calendar.local, letters = calendar.veryShortStandaloneWeekdaySymbols
        let dates = (0..<count).map { calendar.date(byAdding: .day, value: $0 - count + 1, to: today.date) ?? today.date }
        VStack(spacing: gap) {
            HStack(spacing: across) {
                ForEach(0..<7, id: \.self) { i in
                    Text(letters[calendar.component(.weekday, from: dates[i]) - 1])
                        .font(.custom(sansName, fixedSize: max(10.5, side * 0.34)).weight(i == 6 ? .bold : .medium))
                        .foregroundStyle(i == 6 ? paper.ink : paper.muted).frame(width: side)
                }
            }
            ForEach(0..<rows, id: \.self) { row in
                HStack(spacing: across) {
                    ForEach(0..<7, id: \.self) { column in
                        let i = row * 7 + column
                        DaySquare(mark: today.marks[today.marks.count - count + i], number: calendar.component(.day, from: dates[i]),
                                  side: side, paper: paper, level: i == count - 1 ? today.progress : nil)
                    }
                }
            }
        }
    }
}

struct TodayFace: View {
    enum Size { case small, medium, large, circle, lines, line }
    let today: Today, size: Size, paper: Paper

    private var words: String { (today.words ?? 0).formatted(.number.locale(Calendar.english)) }
    private var goal: String { today.goal.formatted(.number.locale(Calendar.english)) }
    private var streak: String { "\(today.streak.formatted(.number.locale(Calendar.english)))-day streak" }

    var body: some View {
        Group {
            switch size {
            case .small: small
            case .medium: medium
            case .large: large
            case .circle: circle
            case .lines: lines
            case .line: line
            }
        }
        .foregroundStyle(paper.ink)
        // Larger than this, the words no longer fit beside the days.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }
    var spoken: String {
        guard today.words != nil else { return "Today’s page" }
        return "\(words) of \(goal) words today." + (today.met ? " Goal met." : "") + (today.streak > 1 ? " \(streak)." : "")
    }

    // ---- The Home Screen

    private func count(_ points: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if today.words == nil {
                Text("Today’s page").font(.custom("Wordhoard Serif", fixedSize: points * 0.62).weight(.semibold)).lineLimit(2).minimumScaleFactor(0.7).lineSpacing(-2)
            } else {
                Text(words).font(.custom("Wordhoard Serif", fixedSize: points).weight(.semibold)).monospacedDigit().tracking(-points * 0.03).lineLimit(1).minimumScaleFactor(0.5)
                    .foregroundStyle(today.met ? paper.accent : paper.ink).widgetGreen(today.met)
                Text("of \(goal) words").font(.sans(13)).foregroundStyle(paper.muted).lineLimit(1).minimumScaleFactor(0.7)
            }
        }
    }
    private var small: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                DaySquare(mark: today.met ? .met : nil, number: Calendar.local.component(.day, from: today.date), side: 34, paper: paper, level: today.progress)
                if today.streak > 1 {
                    Text(streak.replacingOccurrences(of: " ", with: "\n")).font(.sans(13, .semibold)).lineSpacing(-1).lineLimit(2).minimumScaleFactor(0.7)
                }
            }
            Spacer(minLength: 4)
            count(42)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
    private func label(_ text: String) -> some View { Text(text).font(.sans(13, .semibold)).lineLimit(1).minimumScaleFactor(0.7) }
    private var medium: some View {
        GeometryReader { area in
            let gap: CGFloat = 4, side = min(28, (area.size.width * 0.65 - gap * 6) / 7)
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 0) {
                    if today.words != nil { label("Today") }
                    Spacer(minLength: 0)
                    count(42)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 0) {
                    if today.streak > 1 { label(streak) }
                    Spacer(minLength: 0)
                    DayRows(today: today, rows: 2, side: side, gap: gap, paper: paper)
                }
                .fixedSize(horizontal: true, vertical: false)
            }
            .frame(width: area.size.width, height: area.size.height)
        }
    }
    private var large: some View {
        GeometryReader { area in
            let gap: CGFloat = 5, side = min((area.size.width - gap * 6) / 7, (area.size.height * 0.7 - gap * 5 - 14) / 5)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .lastTextBaseline) {
                    count(46)
                    Spacer(minLength: 8)
                    if today.streak > 1 { Text(streak).font(.sans(14, .semibold)).lineLimit(1).minimumScaleFactor(0.7) }
                }
                .padding(.top, -8) // The space above the digits.
                Spacer(minLength: 6)
                DayRows(today: today, rows: 5, side: side, gap: gap, paper: paper, width: area.size.width)
            }
            .frame(width: area.size.width, height: area.size.height)
        }
    }

    // ---- The Lock Screen

    private var circle: some View {
        ZStack {
            Circle().inset(by: 3).stroke(.primary.opacity(0.28), lineWidth: 5)
            if today.words != nil {
                Circle().inset(by: 3).trim(from: 0, to: today.progress).stroke(.primary, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                    .rotationEffect(.degrees(-90)).widgetGreen()
                VStack(spacing: 0) {
                    Text(words).font(.custom("Wordhoard Serif", fixedSize: 19).weight(.bold)).monospacedDigit().tracking(-0.4).lineLimit(1).minimumScaleFactor(0.55)
                    if today.met { Tick().stroke(.primary, style: Tick.stroke(12)).frame(width: 12, height: 9) }
                    else { Text(today.words == 1 ? "word" : "words").font(.custom(sansName, fixedSize: 9.5).weight(.semibold)) }
                }
                .padding(.horizontal, 9)
            } else {
                Image(systemName: "pencil.line").font(.system(size: 22, weight: .semibold))
            }
        }
    }
    private var lines: some View {
        VStack(alignment: .leading, spacing: 3) {
            if today.words == nil { Text("Today’s page").font(.custom("Wordhoard Serif", fixedSize: 20).weight(.semibold)) }
            else {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text(words).font(.custom("Wordhoard Serif", fixedSize: 23).weight(.bold)).monospacedDigit().tracking(-0.4)
                    Text("of \(goal) words").font(.custom(sansName, fixedSize: 14).weight(.medium)).minimumScaleFactor(0.7)
                }
                .lineLimit(1)
                GeometryReader { area in
                    Capsule().fill(.primary.opacity(0.28))
                    Capsule().fill(.primary).frame(width: today.progress > 0 ? max(5, area.size.width * today.progress) : 0).widgetGreen()
                }
                .frame(height: 5)
                if today.streak > 1 {
                    Text(streak).font(.custom(sansName, fixedSize: 14).weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    @ViewBuilder private var line: some View {
        if today.words == nil { Text("Today’s page") }
        else {
            let count = "\(words) of \(goal) words"
            ViewThatFits {
                if today.streak > 1 { Text("\(count) · \(streak)") }
                Text(count)
            }
        }
    }
}
extension View {
    // The parts that take the tint when the Home Screen or the Lock Screen has one.
    func widgetGreen(_ on: Bool = true) -> some View { widgetAccentable(on) }
}
