import SwiftUI
import WidgetKit

// The widgets besides Today's words: a moon that fills up, the last seven days,
// the year, a shelf of months, the badges, the latest manuscript and an idea.

private func whole(_ n: Int) -> String { n.formatted(.number.locale(Calendar.english)) }
private func serif(_ size: CGFloat, _ weight: Font.Weight = .semibold) -> Font { .custom("Wordhoard Serif", fixedSize: size).weight(weight) }
private func sans(_ size: CGFloat, _ weight: Font.Weight = .medium) -> Font { .custom(sansName, fixedSize: size).weight(weight) }
private func rgb(_ hex: UInt32) -> Color {
    Color(.sRGB, red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
}
/// The same every time for the same text or number, unlike Hasher.
private func fixedHash(_ text: String) -> UInt64 { text.utf8.reduce(14_695_981_039_346_656_037) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 } }
private func scatter(_ n: Int) -> Double {
    var z = UInt64(n + 1) &* 0x9e37_79b9_7f4a_7c15
    z = (z ^ (z >> 30)) &* 0xbf58_476d_1ce4_e5b9
    z = (z ^ (z >> 27)) &* 0x94d0_49bb_1331_11eb
    return Double((z ^ (z >> 31)) >> 11) / Double(1 << 53)
}

/// A large number over what it counts.
private struct Total: View {
    let number: String, label: String, points: CGFloat, paper: Paper
    var green = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(number).font(serif(points)).monospacedDigit().tracking(-points * 0.03).foregroundStyle(green ? paper.accent : paper.ink).widgetGreen(green)
            Text(label).font(sans(13)).foregroundStyle(paper.muted)
        }
        .lineLimit(1).minimumScaleFactor(0.6)
    }
}

/// The number in front, or the widget's name while nothing is known, such as before the first page.
private struct Headline: View {
    let number: Int?, label: String, name: String, points: CGFloat, small: CGFloat, paper: Paper
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(number.map(whole) ?? name).font(serif(number == nil ? points * 0.72 : points)).monospacedDigit().tracking(number == nil ? 0 : -points * 0.03).foregroundStyle(paper.ink)
            if number != nil { Text(label).font(sans(small)).foregroundStyle(paper.muted) }
        }
        .lineLimit(1).minimumScaleFactor(0.6)
    }
}
private func sum(_ counts: some Sequence<Int?>) -> Int? {
    let known = counts.compactMap(\.self)
    return known.isEmpty ? nil : known.reduce(0, +)
}

// ---- The moon

/// The bright part of a moon that fills from the right.
struct MoonShape: Shape {
    var part: Double
    func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2, c = CGPoint(x: rect.midX, y: rect.midY)
        let bulge = r * (1 - 2 * min(1, max(0, part))) // Of the edge of the shadow, to the right.
        return Path { p in
            p.addArc(center: c, radius: r, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
            for i in 1...40 {
                let a = Double.pi / 2 - Double(i) / 40 * Double.pi
                p.addLine(to: CGPoint(x: c.x + bulge * cos(a), y: c.y + r * sin(a)))
            }
            p.closeSubpath()
        }
    }
}
struct Moon: View {
    let part: Double
    var plain = false // One color, where iOS brings it.
    private static let seas: [(Double, Double, Double, Double)] = [(0.36, 0.30, 0.25, 0.20), (0.62, 0.25, 0.17, 0.14), (0.69, 0.45, 0.22, 0.24), (0.30, 0.55, 0.20, 0.25), (0.52, 0.71, 0.15, 0.11), (0.45, 0.47, 0.10, 0.08), (0.73, 0.70, 0.07, 0.07)]
    var body: some View {
        GeometryReader { area in
            let side = min(area.size.width, area.size.height), lit = MoonShape(part: part)
            ZStack {
                if plain {
                    Circle().fill(.primary.opacity(0.14))
                    Circle().strokeBorder(.primary.opacity(0.4), lineWidth: 1)
                    lit.fill(.primary).widgetGreen()
                } else {
                    Circle().fill(rgb(0x2b3954))
                    ZStack {
                        Circle().fill(RadialGradient(colors: [rgb(0xfffaea), rgb(0xf6e6bd), rgb(0xe3c98f)], center: UnitPoint(x: 0.6, y: 0.38), startRadius: 0, endRadius: side * 0.68))
                        ForEach(Array(Self.seas.enumerated()), id: \.offset) { _, sea in
                            Ellipse().fill(rgb(0xbf9f63).opacity(0.3)).frame(width: side * sea.2, height: side * sea.3).position(x: side * sea.0, y: side * sea.1)
                        }
                        .blur(radius: side * 0.012)
                    }
                    .clipShape(lit)
                }
            }
            .frame(width: side, height: side)
        }
        .aspectRatio(1, contentMode: .fit)
    }
}
/// A hill along the bottom, `height` of the whole at its highest.
private struct Hills: Shape {
    let height: Double, phase: Double, waves: Double
    func path(in rect: CGRect) -> Path {
        Path { p in
            p.move(to: CGPoint(x: 0, y: rect.maxY))
            for i in 0...60 {
                let x = Double(i) / 60, y = height * (0.72 + 0.2 * sin(x * waves + phase) + 0.08 * sin(x * waves * 2.3 + phase * 2))
                p.addLine(to: CGPoint(x: rect.width * x, y: rect.maxY - rect.height * y))
            }
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            p.closeSubpath()
        }
    }
}
/// The night behind the words: a star for each day of the streak, and the moon.
struct Sky: View {
    let today: Today, wide: Bool
    static let most = 90
    var body: some View {
        GeometryReader { area in
            let w = area.size.width, h = area.size.height, side = h * (wide ? 0.47 : 0.43)
            let moon = CGPoint(x: wide ? w * 0.79 : w * 0.67, y: h * (wide ? 0.36 : 0.32))
            ZStack {
                LinearGradient(colors: [rgb(0x0e1a30), rgb(0x1d3350), rgb(0x3a5a6c)], startPoint: .top, endPoint: .bottom)
                Canvas { canvas, size in
                    for i in 0..<min(today.streak, Self.most) {
                        // Never behind the moon or the words, where nobody could count it.
                        var place = CGPoint.zero
                        for attempt in 0..<30 {
                            place = CGPoint(x: size.width * (0.04 + 0.92 * scatter(i * 40 + attempt * 2)), y: size.height * (0.05 + 0.60 * scatter(i * 40 + attempt * 2 + 1)))
                            let behindWords = place.x < moon.x && place.y > size.height * 0.47
                            if hypot(place.x - moon.x, place.y - moon.y) > side * 0.6, !behindWords { break }
                        }
                        let r = 0.7 + 1.0 * scatter(i + 9_000), bright = 0.55 + 0.45 * scatter(i + 8_000)
                        canvas.fill(Path(ellipseIn: CGRect(x: place.x - r, y: place.y - r, width: r * 2, height: r * 2)), with: .color(rgb(0xfff6dc).opacity(bright)))
                    }
                }
                Circle().fill(RadialGradient(colors: [rgb(0xf6e6bd).opacity(0.42 * today.progress.squareRoot()), .clear], center: .center, startRadius: side * 0.42, endRadius: side * (today.met ? 1.25 : 0.95)))
                    .frame(width: side * 2.5, height: side * 2.5).position(moon)
                Moon(part: today.progress).frame(width: side, height: side).position(moon)
                Hills(height: 0.44, phase: wide ? 0.4 : 1.2, waves: wide ? 7 : 4.2).fill(rgb(0x1d3a45))
                Hills(height: 0.36, phase: wide ? 2.9 : 3.6, waves: wide ? 5 : 3.4).fill(rgb(0x122a30))
            }
        }
    }
}
struct MoonFace: View {
    let today: Today
    var sky = true, plain = false // Without the sky, the moon is part of the words.
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !sky { Moon(part: today.progress, plain: plain).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing).padding(.bottom, 4) }
            else { Spacer(minLength: 0) }
            if let words = today.words {
                Text(whole(words)).font(serif(34)).monospacedDigit().tracking(-1)
                Text(today.met ? "words today" : "of \(whole(today.goal)) words").font(sans(13)).opacity(0.82)
            } else { Text("Today’s page").font(serif(20)) }
        }
        .foregroundStyle(sky ? AnyShapeStyle(rgb(0xfff9ea)) : AnyShapeStyle(.primary))
        .lineLimit(1).minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        .said(today.moon)
    }
}
struct MoonCircle: View {
    let today: Today
    var body: some View { Moon(part: today.progress, plain: true).padding(5).said(today.moon) }
}
private extension Today {
    var moon: String { words.map { "Moon: \(whole($0)) words today, goal \(whole(goal)), streak \(whole(streak))" } ?? "Today’s page" }
}
private extension View {
    /// One sentence for VoiceOver instead of every number and letter.
    func said(_ words: String) -> some View { accessibilityElement(children: .ignore).accessibilityLabel(words) }
}

// ---- The last seven days

struct WeekFace: View {
    enum Size { case small, medium, lines }
    let today: Today, size: Size, paper: Paper
    private var week: [Int?] { Array(today.counts.suffix(7)) }
    // Days after the last one Wordhoard was open may have words from another device.
    private var total: Int? { today.words == nil ? nil : sum(week) }

    private func bars(radius: CGFloat, gap: CGFloat, letters: Bool) -> some View {
        let most = max(Double(today.goal) * 1.15, Double(week.compactMap(\.self).max() ?? 0), 1), calendar = Calendar.local
        return VStack(spacing: 4) {
            GeometryReader { area in
                let goal = area.size.height * (1 - Double(today.goal) / most)
                ZStack(alignment: .bottom) {
                    HStack(alignment: .bottom, spacing: gap) {
                        ForEach(0..<7, id: \.self) { i in
                            let words = week[i] ?? 0, met = i == 6 ? today.met : today.marks[today.marks.count - 7 + i] == .met
                            UnevenRoundedRectangle(topLeadingRadius: radius, bottomLeadingRadius: 1.5, bottomTrailingRadius: 1.5, topTrailingRadius: radius)
                                .fill(words == 0 ? paper.line : met ? paper.accent : paper.level).widgetGreen(met)
                                .frame(height: words == 0 ? 3 : max(5, area.size.height * Double(words) / most))
                        }
                    }
                    if today.goal > 0 {
                        Path { $0.move(to: CGPoint(x: 0, y: goal)); $0.addLine(to: CGPoint(x: area.size.width, y: goal)) }
                            .stroke(paper.muted.opacity(0.7), style: StrokeStyle(lineWidth: 1, lineCap: .round, dash: [1, 4]))
                    }
                }
                .frame(maxHeight: .infinity, alignment: .bottom)
            }
            if letters {
                HStack(spacing: gap) {
                    ForEach(0..<7, id: \.self) { i in
                        let day = calendar.date(byAdding: .day, value: i - 6, to: today.date) ?? today.date
                        Text(calendar.veryShortStandaloneWeekdaySymbols[calendar.component(.weekday, from: day) - 1])
                            .font(sans(11, i == 6 ? .bold : .medium)).foregroundStyle(i == 6 ? paper.ink : paper.muted).frame(maxWidth: .infinity)
                    }
                }
            }
        }
    }
    var body: some View { face.said(total.map { "Last 7 days: \(whole($0)) words" } ?? "Last 7 days") }
    @ViewBuilder private func number(_ points: CGFloat) -> some View {
        if let total { Total(number: whole(total), label: "words in 7 days", points: points, paper: paper) }
        else { Text("Last 7 days").font(serif(20)).foregroundStyle(paper.ink).lineLimit(1).minimumScaleFactor(0.6) }
    }
    @ViewBuilder private var face: some View {
        switch size {
        case .small:
            VStack(alignment: .leading, spacing: 10) {
                number(32).padding(.top, -6)
                bars(radius: 4, gap: 5, letters: true)
            }
        case .medium:
            HStack(alignment: .bottom, spacing: 20) {
                number(38).frame(maxWidth: 124, alignment: .leading)
                bars(radius: 6, gap: 9, letters: true)
            }
        case .lines:
            HStack(alignment: .bottom, spacing: 12) {
                VStack(alignment: .leading, spacing: -1) {
                    if let total { Text(whole(total)).font(serif(21, .bold)).monospacedDigit() }
                    Text(total == nil ? "7 days" : "in 7 days").font(sans(12, .semibold))
                }
                .lineLimit(1).minimumScaleFactor(0.6)
                bars(radius: 2.5, gap: 3.5, letters: false).padding(.vertical, 4)
            }
        }
    }
}

// ---- The year

struct YearFace: View {
    let today: Today, large: Bool, paper: Paper
    // Of the days that are drawn.
    private var total: Int? { large ? today.twelveMonths : sum(today.counts.suffix(26 * 7)) }
    private var span: String { large ? "words in 12 months" : "words in 6 months" }
    private func color(_ words: Int?) -> Color {
        guard let words, words > 0 else { return words == nil ? paper.faint : paper.line.opacity(0.75) }
        let part = Double(words) / Double(max(1, today.goal))
        return part >= 1 ? paper.accent : part >= 0.5 ? paper.accent.opacity(0.62) : paper.accent.opacity(0.32)
    }
    var body: some View { Group { if large { months } else { weeks } }.said(total.map { "Calendar: \(whole($0)) \(span)" } ?? "Calendar") }

    private var weeks: some View {
        GeometryReader { area in
            let columns = 26, gap: CGFloat = 2.5, pitch = min((area.size.width + gap) / CGFloat(columns), (area.size.height - 42) / 7), side = pitch - gap, calendar = Calendar.local
            let days = Array(today.counts.suffix(columns * 7)), across = (area.size.width - side) / CGFloat(columns - 1)
            VStack(alignment: .leading, spacing: 0) {
                Headline(number: total, label: span, name: "Calendar", points: 26, small: 13, paper: paper).padding(.top, -6)
                Spacer(minLength: 4)
                ZStack(alignment: .topLeading) {
                    ForEach(0..<columns, id: \.self) { week in
                        let first = calendar.date(byAdding: .day, value: week * 7 - days.count + 1, to: today.date) ?? today.date
                        if calendar.component(.day, from: first) <= 7, week < columns - 1 {
                            Text(calendar.shortStandaloneMonthSymbols[calendar.component(.month, from: first) - 1]).font(sans(10.5)).foregroundStyle(paper.muted)
                                .fixedSize().offset(x: across * CGFloat(week))
                        }
                    }
                }
                .frame(height: 15, alignment: .topLeading)
                HStack(spacing: across - side) {
                    ForEach(0..<columns, id: \.self) { week in
                        VStack(spacing: gap) {
                            ForEach(0..<7, id: \.self) { day in
                                let words = days[week * 7 + day]
                                RoundedRectangle(cornerRadius: side * 0.25).fill(color(words)).frame(width: side, height: side).widgetGreen((words ?? 0) >= today.goal)
                            }
                        }
                    }
                }
            }
        }
    }

    private var months: some View {
        GeometryReader { area in
            let calendar = Calendar.local, across: CGFloat = 16, width = (area.size.width - across * 2) / 3, pitch = width / 7
            let first = calendar.dateInterval(of: .month, for: today.date)?.start ?? today.date
            VStack(alignment: .leading, spacing: 0) {
                Headline(number: total, label: span, name: "Calendar", points: 34, small: 14, paper: paper).padding(.top, -8)
                ForEach(0..<4, id: \.self) { row in
                    Spacer(minLength: 2)
                    HStack(alignment: .top, spacing: across) {
                        ForEach(0..<3, id: \.self) { column in
                            month(calendar.date(byAdding: .month, value: row * 3 + column - 11, to: first) ?? first, width: width, pitch: min(pitch, (area.size.height - 48) / 4 / 7.1))
                        }
                    }
                }
            }
        }
    }
    private func month(_ first: Date, width: CGFloat, pitch: CGFloat) -> some View {
        let calendar = Calendar.local, noon = calendar.noon(first), length = calendar.range(of: .day, in: .month, for: first)?.count ?? 30
        let start = (calendar.component(.weekday, from: noon) - Calendar.current.firstWeekday + 7) % 7
        let past = calendar.dateComponents([.day], from: noon, to: today.date).day ?? 0
        let wide = width / 7, side = min(pitch, wide) - 2
        return VStack(alignment: .leading, spacing: 2) {
            Text(calendar.shortStandaloneMonthSymbols[calendar.component(.month, from: noon) - 1]).font(sans(11, .semibold)).foregroundStyle(paper.muted)
            ZStack(alignment: .topLeading) {
                ForEach(0..<length, id: \.self) { day in
                    let back = past - day, cell = start + day
                    let words = back >= 0 && back < today.counts.count ? today.counts[today.counts.count - 1 - back] : nil
                    RoundedRectangle(cornerRadius: side * 0.25).fill(color(words)).widgetGreen((words ?? 0) >= today.goal)
                        .overlay { if back == 0 { RoundedRectangle(cornerRadius: side * 0.25 + 1).stroke(paper.ink, lineWidth: 1.2).padding(-1.2) } }
                        .frame(width: wide - 2, height: side)
                        .offset(x: wide * CGFloat(cell % 7), y: pitch * CGFloat(cell / 7))
                }
            }
            .frame(width: width, height: pitch * 6, alignment: .topLeading)
        }
    }
}

// ---- The bookshelf

/// Cloth, as on the covers in the drawings of the badges.
enum Cloth: Int, CaseIterable {
    case green, navy, red, ochre, teal, plum
    var color: Color { rgb([0x3f6140, 0x2c4a70, 0x9a3a30, 0xb9822c, 0x2d6a6b, 0x67456a][rawValue]) }
    static let gold = rgb(0xe9c987)
    /// Of January to December. No two neighbors are alike.
    static func of(_ month: Int) -> Color { [navy, red, green, plum, ochre, teal, red, navy, ochre, green, plum, teal][month].color }
}
struct Month: Equatable { let number: Int, name: String, letter: String, words: Int }
extension Today {
    /// The words of the twelve months, or nil while nothing is known about any of their days.
    var twelveMonths: Int? {
        let calendar = Calendar.local, start = calendar.date(byAdding: .month, value: -11, to: calendar.dateInterval(of: .month, for: date)?.start ?? date) ?? date
        return sum(counts.suffix((calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: calendar.startOfDay(for: date)).day ?? 0) + 1))
    }
    /// Twelve months, this one last.
    var months: [Month] {
        let calendar = Calendar.local
        var sums: [Int: Int] = [:]
        for (i, words) in counts.reversed().enumerated() {
            guard let words, let day = calendar.date(byAdding: .day, value: -i, to: date) else { continue }
            let parts = calendar.dateComponents([.year, .month], from: day)
            sums[(parts.year ?? 0) * 12 + (parts.month ?? 1) - 1, default: 0] += words
        }
        let now = calendar.dateComponents([.year, .month], from: date), last = (now.year ?? 0) * 12 + (now.month ?? 1) - 1
        return (0..<12).map { i in
            let month = last - 11 + i
            return Month(number: month % 12, name: calendar.shortStandaloneMonthSymbols[month % 12], letter: calendar.veryShortStandaloneMonthSymbols[month % 12], words: sums[month] ?? 0)
        }
    }
}
private struct Spine: View {
    let cloth: Color, plain: Bool, name: String?, paper: Paper
    var body: some View {
        GeometryReader { area in
            let w = area.size.width, h = area.size.height
            let shape = UnevenRoundedRectangle(topLeadingRadius: 3, bottomLeadingRadius: 1, bottomTrailingRadius: 1, topTrailingRadius: 3)
            ZStack {
                if plain { shape.fill(paper.level).widgetGreen(); shape.strokeBorder(.primary.opacity(0.5), lineWidth: 1) }
                else {
                    shape.fill(cloth)
                    shape.fill(LinearGradient(stops: [.init(color: .black.opacity(0.22), location: 0), .init(color: .white.opacity(0.16), location: 0.3), .init(color: .clear, location: 0.6), .init(color: .black.opacity(0.25), location: 1)], startPoint: .leading, endPoint: .trailing))
                }
                if h > 26 {
                    let band = plain ? AnyShapeStyle(.primary.opacity(0.6)) : AnyShapeStyle(Cloth.gold)
                    VStack(spacing: 2) { Rectangle().fill(band).frame(height: 1); Rectangle().fill(band).frame(height: 1); Spacer(); Rectangle().fill(band).frame(height: 1); Rectangle().fill(band).frame(height: 1) }
                        .padding(.vertical, min(9, h * 0.1))
                }
                if let name, h > 48 {
                    Text(name).font(serif(min(17, w * 0.42), .semibold)).foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(rgb(0xfaeecb)))
                        .fixedSize().rotationEffect(.degrees(-90))
                }
            }
        }
    }
}
struct ShelfFace: View {
    let today: Today, large: Bool, paper: Paper, plain: Bool

    private func shelf(_ months: ArraySlice<Month>, most: Int, art: Int, thick: CGFloat, gap: CGFloat) -> some View {
        let empty = months.prefix { $0.words == 0 }.count
        return VStack(spacing: 0) {
            GeometryReader { area in
                let w = (area.size.width - gap * CGFloat(months.count - 1)) / CGFloat(months.count)
                ZStack(alignment: .bottomLeading) {
                    // Where there is nothing to remember yet.
                    if CGFloat(empty) * (w + gap) > area.size.height * 0.75 {
                        BadgeArt.picture(art).frame(width: area.size.height * 0.92, height: area.size.height * 0.92).offset(x: (CGFloat(empty) * (w + gap) - area.size.height * 0.92) / 2, y: area.size.height * 0.035)
                    }
                    HStack(alignment: .bottom, spacing: gap) {
                        ForEach(Array(months.enumerated()), id: \.offset) { i, month in
                            let part = Double(month.words) / Double(max(1, most)), trim = large ? 0.08 * scatter(i + month.name.count * 7 + art) : 0.16 * scatter(i * 3 + 5)
                            Group {
                                if month.words > 0 { Spine(cloth: Cloth.of(month.number), plain: plain, name: large ? month.name : nil, paper: paper) }
                                else { Color.clear }
                            }
                            .frame(width: w * (1 - trim), height: max(10, area.size.height * (0.2 + 0.8 * part.squareRoot()))).frame(width: w)
                        }
                    }
                    .frame(maxHeight: .infinity, alignment: .bottom)
                }
            }
            RoundedRectangle(cornerRadius: 1.5).fill(plain ? AnyShapeStyle(.primary.opacity(0.6)) : AnyShapeStyle(LinearGradient(colors: [rgb(0xb98a57), rgb(0x8a6239)], startPoint: .top, endPoint: .bottom))).frame(height: thick)
        }
    }
    var body: some View {
        // A few words in the first month don’t make a tall book.
        let months = today.months, most = max(months.map(\.words).max() ?? 0, today.goal * 15), total = today.twelveMonths
        VStack(alignment: .leading, spacing: 0) {
            Headline(number: total, label: "words in 12 months", name: "Bookshelf", points: large ? 34 : 24, small: large ? 14 : 13, paper: paper).padding(.top, large ? -8 : -5)
            if large {
                shelf(months[0..<6], most: most, art: 12, thick: 7, gap: 5).padding(.top, 8)
                shelf(months[6..<12], most: most, art: 9, thick: 7, gap: 5).padding(.top, 14)
            } else {
                shelf(months[...], most: most, art: 12, thick: 5, gap: 3).padding(.top, 6)
                HStack(spacing: 3) {
                    ForEach(Array(months.enumerated()), id: \.offset) { i, month in
                        Text(month.letter).font(sans(10.5, i == 11 ? .bold : .medium)).foregroundStyle(i == 11 ? paper.ink : paper.muted).frame(maxWidth: .infinity)
                    }
                }
                .padding(.top, 3).padding(.bottom, -4)
            }
        }
        .said(total.map { "Bookshelf: \(whole($0)) words in 12 months" } ?? "Bookshelf")
    }
}

// ---- Badges

/// The drawings, cut out of public/collection.webp and the others by build-page.sh.
enum BadgeArt {
    nonisolated(unsafe) static var bundle = Bundle.main
    static func picture(_ id: Int) -> some View {
        let file = bundle.url(forResource: String(id), withExtension: "heic", subdirectory: "art"), image = file.flatMap { PlatformImage(contentsOfFile: $0.path) }
        return Group {
            // In color also where iOS tints the rest. In one color nobody would know the wren.
            if let image { Image(platform: image).resizable().widgetAccentedRenderingMode(.fullColor).scaledToFit() } else { Color.clear }
        }
    }
}
#if canImport(UIKit)
typealias PlatformImage = UIImage
private extension Image { init(platform image: UIImage) { self.init(uiImage: image) } }
#else
typealias PlatformImage = NSImage
private extension Image { init(platform image: NSImage) { self.init(nsImage: image) } }
#endif

struct BadgesFace: View {
    enum Size { case small, medium, large }
    private let badges: TodayFile.Badges, size: Size, paper: Paper, known: Bool
    /// nil until Wordhoard has been opened.
    init(badges: TodayFile.Badges?, size: Size, paper: Paper) {
        self.badges = badges ?? .init(earned: [.init(id: 9, name: "Badges")], count: 0, total: 0, progress: 0, left: "")
        (self.size, self.paper, known) = (size, paper, badges != nil)
    }
    private var bar: some View {
        GeometryReader { area in
            Capsule().fill(paper.line)
            Capsule().fill(paper.accent).frame(width: max(4, area.size.width * badges.progress)).widgetGreen()
        }
        .frame(height: 4)
    }
    private func name(_ text: String, _ points: CGFloat = 16) -> some View { Text(text).font(serif(points)).foregroundStyle(paper.ink).lineLimit(1).minimumScaleFactor(0.65) }
    private func small(_ text: String) -> some View { Text(text).font(sans(12)).foregroundStyle(paper.muted).lineLimit(1).minimumScaleFactor(0.65) }

    private func latest(_ badge: TodayFile.Badges.Badge) -> some View {
        VStack(spacing: 3) {
            BadgeArt.picture(badge.id).frame(maxWidth: .infinity, maxHeight: .infinity)
            name(badge.name)
        }
    }
    private func coming(_ badge: TodayFile.Badges.Badge) -> some View { BadgeArt.picture(badge.id).saturation(0.25).opacity(paper == .day || paper == .cream ? 0.55 : 0.75) }
    @ViewBuilder private func next() -> some View {
        if let next = badges.next {
            VStack(spacing: 3) {
                coming(next).frame(maxWidth: .infinity, maxHeight: .infinity)
                name(next.name)
                small(badges.left).padding(.bottom, 3)
                bar.padding(.horizontal, 6)
            }
        }
    }
    private var words: String {
        guard known else { return "Badges" }
        let latest = badges.earned.first.map { "Latest badge: \($0.name)" }, next = badges.next.map { "Next badge: \($0.name), \(badges.left)" }
        return [latest, next].compactMap(\.self).joined(separator: ". ")
    }
    var body: some View { (known ? AnyView(face) : AnyView(latest(badges.earned[0]))).said(words) }
    @ViewBuilder private var face: some View {
        switch size {
        case .small: if let first = badges.earned.first { latest(first).padding(-3) } else { next() }
        case .medium:
            HStack(spacing: 18) {
                if let first = badges.earned.first { VStack(spacing: 0) { latest(first); small("Latest badge").padding(.bottom, 4) } }
                if badges.earned.first != nil, badges.next != nil { Rectangle().fill(paper.line).frame(width: 1) }
                next()
            }
        case .large:
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(whole(badges.count)).font(serif(34)).foregroundStyle(paper.ink)
                    Text("of \(whole(badges.total)) badges").font(sans(14)).foregroundStyle(paper.muted)
                }
                .lineLimit(1).padding(.top, -8)
                let shown = Array(badges.earned.prefix(9))
                if shown.isEmpty { next() }
                else if shown.count < 3 { HStack(spacing: 18) { ForEach(shown, id: \.id) { latest($0) } } }
                else {
                    ForEach(0..<((shown.count + 2) / 3), id: \.self) { row in
                        HStack(spacing: 10) {
                            ForEach(0..<3, id: \.self) { column in
                                let place = row * 3 + column
                                if place < shown.count {
                                    VStack(spacing: 2) { BadgeArt.picture(shown[place].id).frame(maxWidth: .infinity, maxHeight: .infinity); name(shown[place].name, 12.5) }
                                } else { Color.clear }
                            }
                        }
                    }
                }
                if (1..<6).contains(shown.count), let next = badges.next {
                    Rectangle().fill(paper.line).frame(height: 1).padding(.top, 2)
                    HStack(spacing: 14) {
                        coming(next).frame(width: 64, height: 60)
                        VStack(alignment: .leading, spacing: 3) { name(next.name); small(badges.left).padding(.bottom, 3); bar }
                    }
                }
            }
        }
    }
}

// ---- The latest manuscript

struct Cover: View {
    let cloth: Color
    var body: some View {
        ZStack {
            cloth
            LinearGradient(stops: [.init(color: .black.opacity(0.3), location: 0), .init(color: .white.opacity(0.14), location: 0.035), .init(color: .black.opacity(0.16), location: 0.075), .init(color: .clear, location: 0.12), .init(color: .black.opacity(0.14), location: 1)], startPoint: .leading, endPoint: .trailing)
        }
    }
}
struct BookFace: View {
    let book: TodayFile.Book?, medium: Bool, paper: Paper, plain: Bool
    var cloth: Color { Self.cloth(book) }
    static func cloth(_ book: TodayFile.Book?) -> Color { book.map { $0.title.isEmpty ? Cloth.green.color : Cloth.allCases[Int(fixedHash($0.title) % UInt64(Cloth.allCases.count))].color } ?? Cloth.green.color }
    private var title: String { book.map { $0.title.isEmpty ? "Latest manuscript" : $0.title } ?? "Your manuscript" }
    private var gold: AnyShapeStyle { plain ? AnyShapeStyle(.primary) : AnyShapeStyle(Cloth.gold) }

    private func front(title size: CGFloat, count: Bool) -> some View {
        // Beside the title, a cover with nothing of its own only has the picture.
        let bare = medium && book?.title.isEmpty != false, picture = size * (bare ? 2.6 : title.count > 22 ? 1.1 : 1.5)
        return VStack(spacing: 0) {
            if bare { Spacer(minLength: 0) }
            Group {
                if let data = book?.icon, let image = PlatformImage(data: data) { Image(platform: image).renderingMode(.template).resizable().scaledToFit() }
                else { Image(systemName: "text.book.closed").resizable().scaledToFit().fontWeight(.light) }
            }
            .frame(width: picture, height: picture).foregroundStyle(gold).widgetGreen()
            Spacer(minLength: 3)
            if !bare { Text(title).font(serif(title.count > 22 ? size * 0.8 : size)).foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(rgb(0xfdf3d8))).multilineTextAlignment(.center).lineLimit(5).minimumScaleFactor(0.5).lineSpacing(-1)
            Spacer(minLength: 3) }
            if count, let book { Text("\(whole(book.words)) words").font(sans(11.5)).foregroundStyle(gold).lineLimit(1).minimumScaleFactor(0.7) }
            else if !bare { Rectangle().fill(gold).frame(width: size * 1.4, height: 1) }
        }
        .padding(.vertical, 10).padding(.horizontal, 9)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay { RoundedRectangle(cornerRadius: medium ? 2 : 8).strokeBorder(gold.opacity(0.75), lineWidth: 1) }
    }
    private var words: String { title + (book.map { $0.goal.map { goal in ", \(whole(book?.words ?? 0)) of \(whole(goal)) words" } ?? ", \(whole($0.words)) words" } ?? "") }
    var body: some View { face.said(words) }
    @ViewBuilder private var face: some View {
        if medium {
            GeometryReader { area in
                HStack(spacing: 16) {
                    front(title: 14, count: false).padding(.vertical, 6).padding(.leading, 11).padding(.trailing, 6)
                        .background { if !plain { Cover(cloth: cloth) } }
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 2, bottomLeadingRadius: 2, bottomTrailingRadius: 5, topTrailingRadius: 5))
                        .shadow(color: .black.opacity(plain ? 0 : 0.28), radius: 4, x: 2, y: 2)
                        .frame(width: area.size.height * 0.74)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(title).font(serif(18)).foregroundStyle(paper.ink).lineLimit(2).minimumScaleFactor(0.75)
                        Spacer(minLength: 4)
                        if let book {
                            Total(number: whole(book.words), label: book.goal.map { "of \(whole($0)) words" } ?? "words", points: 32, paper: paper)
                            if let goal = book.goal {
                                GeometryReader { bar in
                                    Capsule().fill(paper.line)
                                    Capsule().fill(paper.accent).frame(width: max(5, bar.size.width * min(1, Double(book.words) / Double(max(1, goal))))).widgetGreen()
                                }
                                .frame(height: 5).padding(.top, 8)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                }
            }
        } else { front(title: 20, count: true).padding(-5) }
    }
}

// ---- An idea to start from

struct Idea: Codable, Equatable, Sendable { var id: Int, category: String, text: String }
enum Ideas {
    /// Written by build-page.sh from the prompts of the app.
    static func all(in bundle: Bundle = .main) -> [Idea] {
        bundle.url(forResource: "ideas", withExtension: "json").flatMap { try? JSONDecoder().decode([Idea].self, from: Data(contentsOf: $0)) } ?? []
    }
    /// A new one every day and with every tap, and all of them before one comes back.
    static func pick(_ all: [Idea], topic: String?, limit: Int?, on date: Date, turns: Int, calendar: Calendar = .local) -> Idea {
        var ideas = all.filter { topic == nil || $0.category == topic }
        if let limit {
            // A few topics have hardly any short ones.
            let short = ideas.sorted { ($0.text.count, $0.id) < ($1.text.count, $1.id) }
            ideas = Array(short.prefix(max(12, short.count { $0.text.count <= limit })))
        }
        guard !ideas.isEmpty else { return Idea(id: -1, category: "Journal", text: "What do you want to remember about today?") }
        let first = calendar.day("2027-01-01") ?? date, day = calendar.dateComponents([.day], from: first, to: calendar.noon(date)).day ?? 0
        let place = (day + turns) % ideas.count
        return ideas.sorted { (scatter($0.id), $0.id) < (scatter($1.id), $1.id) }[place < 0 ? place + ideas.count : place]
    }
    // How often the button was tapped.
    private static func file() -> URL? { TodayFile.url()?.deletingLastPathComponent().appending(component: "ideas.txt") }
    static func turns() -> Int { file().flatMap { try? String(contentsOf: $0, encoding: .utf8) }.flatMap { Int($0) }.map { max(0, $0 % 1_000_000) } ?? 0 }
    static func turn() throws {
        guard let file = file() else { return }
        try Data(String(turns() + 1).utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
struct Shuffle: View {
    var body: some View { Image(systemName: "shuffle").font(.system(size: 14, weight: .semibold)).foregroundStyle(.white).frame(width: 34, height: 28).background(.white.opacity(0.16), in: Capsule()).contentShape(Rectangle()) }
}
struct IdeaFace<Another: View>: View {
    enum Size { case small, medium, large, lines }
    let idea: Idea, size: Size, plain: Bool
    @ViewBuilder let another: Another
    static var ground: Color { rgb(0x215c45) }
    private var words: some View { Text(idea.text).foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(rgb(0xfff8e6))) }
    private var label: some View { Text(idea.category).font(sans(12.5, .semibold)).foregroundStyle(plain ? AnyShapeStyle(.primary.opacity(0.75)) : AnyShapeStyle(rgb(0xa9dcc0))).lineLimit(1) }
    var body: some View {
        switch size {
        case .lines: words.font(serif(14.5)).lineLimit(4).minimumScaleFactor(0.75).lineSpacing(-1).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: 4) {
                words.font(serif(size == .large ? 30 : size == .medium ? 20 : 16)).lineSpacing(size == .large ? 3 : 0).minimumScaleFactor(0.6).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                HStack { label; Spacer(minLength: 4); another }
            }
        }
    }
}
