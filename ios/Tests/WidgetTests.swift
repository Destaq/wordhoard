import SwiftUI
import WidgetKit
import XCTest
@testable import Wordhoard

// What the widgets say on which day, the file they read, and pictures of them.
// The faces aren't in the app, so this bundle has its own copy of them and of TodayFile.
final class WidgetTests: PageTestCase {
    private let days = "0221220122221222222122222222222222"
    private func file(_ words: Int, goal: Int = 750, streak: Int = 12, met: Bool = false, day: String = "2026-12-30") -> TodayFile {
        TodayFile(day: day, words: words, goal: goal, met: met, streak: streak, days: days, nextGoal: goal)
    }
    private func date(_ day: String, _ hour: Int = 9) -> Date {
        Calendar.local.date(bySettingHour: hour, minute: 0, second: 0, of: Calendar.local.day(day)!)!
    }

    func testDayItWasWritten() {
        let half = Today(file(391), on: date("2026-12-30", 23))
        XCTAssertEqual([half.words, half.goal, half.streak], [391, 750, 12])
        XCTAssertFalse(half.met)
        XCTAssertEqual(half.marks.count, 35)
        XCTAssertEqual(half.marks.compactMap(\.?.rawValue), Array(days + "1"))
        // The day counts for the streak as soon as its goal is met, also after cutting words again.
        let met = Today(file(700, met: true), on: date("2026-12-30"))
        XCTAssertEqual([met.words, met.streak], [700, 13])
        XCTAssertEqual(met.progress, 1)
        XCTAssertEqual(met.marks.last, .met)
    }

    func testMidnight() {
        var written = file(812, met: true)
        written.nextGoal = 200
        let next = Today(written, on: date("2026-12-31", 0))
        XCTAssertEqual([next.words, next.goal, next.streak], [0, 200, 13])
        XCTAssertFalse(next.met)
        XCTAssertEqual(next.marks.suffix(2), [.met, nil])
        // The goal wasn't met, so the streak is over.
        XCTAssertEqual(Today(file(391), on: date("2026-12-31")).streak, 0)
    }

    // The writer may have written on another device meanwhile.
    func testNothingFalseAfterDaysAway() {
        for (day, past) in [("2027-01-01", 2), ("2027-01-20", 21), ("2027-06-01", 153)] {
            let away = Today(file(812, met: true), on: date(day))
            XCTAssertNil(away.words)
            XCTAssertEqual(away.streak, 0)
            XCTAssertTrue(away.marks.suffix(min(35, past)).allSatisfy { $0 == nil })
        }
        for known in [Today(nil, on: .now), Today(file(5), on: date("2026-12-27")), Today(file(5, day: "nonsense"), on: .now)] {
            XCTAssertNil(known.words)
            XCTAssertTrue(known.marks.allSatisfy { $0 == nil })
        }
    }

    // After a flight west the page is dated tomorrow, and today is over.
    func testPageDatedTomorrow() {
        let early = Today(file(391), on: date("2026-12-29"))
        XCTAssertEqual(early.words, 391)
        // The squares are under the dates they belong to, as in the app.
        XCTAssertEqual(Calendar.local.component(.day, from: early.date), 30)
        XCTAssertEqual(early.marks, Today(file(391), on: date("2026-12-30")).marks)
    }

    // Where the clocks change at midnight, one day starts at one o'clock.
    func testDayWithoutMidnight() throws {
        for (zone, short, next) in [("Africa/Cairo", "2026-04-24", "2026-04-25"), ("America/Santiago", "2026-09-06", "2026-09-07"), ("America/Havana", "2026-11-01", "2026-11-02")] {
            var calendar = Calendar.local
            calendar.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
            func at(_ day: String, _ hour: Int) throws -> Date {
                let noon = try XCTUnwrap(calendar.day(day))
                return hour == 0 ? calendar.startOfDay(for: noon) : try XCTUnwrap(calendar.date(bySettingHour: hour, minute: 0, second: 0, of: noon))
            }
            let written = file(812, met: true, day: short)
            for hour in [0, 2, 23] { XCTAssertEqual(Today(written, on: try at(short, hour), calendar: calendar).words, 812, zone) }
            for hour in [0, 23] {
                let today = Today(written, on: try at(next, hour), calendar: calendar)
                XCTAssertEqual([today.words, today.streak], [0, 13], zone)
            }
            let moments = Today.moments(from: try at(short, 9), calendar: calendar)
            XCTAssertEqual(moments[1], try at(next, 0), zone)
            for moment in moments.dropFirst() { XCTAssertEqual(moment, calendar.startOfDay(for: moment), zone) }
        }
    }

    // The words of a year move along with the days.
    func testYear() {
        var written = file(391)
        written.year = (1...370).map { $0 }
        XCTAssertEqual(Today(written, on: date("2026-12-30")).counts, (1...370).map { $0 } + [391])
        XCTAssertEqual(Today(written, on: date("2026-12-31")).counts.suffix(3), [370, 391, 0])
        XCTAssertEqual(Today(written, on: date("2027-01-02")).counts.suffix(4), [391, nil, nil, nil])
        XCTAssertEqual(Today(file(5), on: date("2026-12-30")).counts.suffix(2), [nil, 5])
        written.year = Array(repeating: 10, count: 370)
        let months = Today(written, on: date("2026-12-30")).months
        XCTAssertEqual(months.map(\.letter).joined(), "JFMAMJJASOND")
        XCTAssertEqual(months.map(\.words), [310, 280, 310, 300, 310, 300, 310, 310, 300, 310, 300, 29 * 10 + 391])
        for day in ["2026-12-30", "2026-12-31", "2027-01-01", "2027-03-31", "2027-10-31"] {
            let today = Today(written, on: date(day))
            XCTAssertEqual(today.twelveMonths, today.months.map(\.words).reduce(0, +), day)
        }
        // Some days are still in the file, but none of these months.
        XCTAssertNil(Today(written, on: date("2027-12-05")).twelveMonths)
    }

    // Every idea once before one comes back, a new one every day, and short ones where there is little room.
    func testIdeas() throws {
        let ideas = Ideas.all(in: try plugin())
        XCTAssertEqual(ideas.count, 640)
        let now = date("2026-12-30")
        func pick(_ turns: Int, _ topic: String? = nil, _ limit: Int? = nil, day: String = "2026-12-30") -> Idea { Ideas.pick(ideas, topic: topic, limit: limit, on: date(day), turns: turns) }
        XCTAssertEqual(Set((0..<640).map { pick($0).id }).count, 640)
        XCTAssertEqual(pick(640), pick(0))
        XCTAssertEqual(pick(1), pick(0, day: "2026-12-31"))
        XCTAssertEqual(pick(3), pick(1, day: "2027-01-01"))
        for topic in Set(ideas.map(\.category)) {
            for limit in [80, 90] {
                let some = (0..<200).map { pick($0, topic, limit) }
                XCTAssertTrue(some.allSatisfy { $0.category == topic && $0.text.count <= 101 }, topic)
                XCTAssertGreaterThanOrEqual(Set(some.map(\.id)).count, 12)
            }
        }
        XCTAssertTrue((0..<300).allSatisfy { pick($0, nil, 80).text.count <= 80 })
        XCTAssertFalse(Ideas.pick([], topic: nil, limit: nil, on: now, turns: 0).text.isEmpty)
    }

    func testMoments() {
        let moments = Today.moments(from: date("2026-12-30", 22))
        XCTAssertEqual(moments[1], date("2026-12-31", 0))
        XCTAssertEqual(moments, moments.sorted())
        let last = Today(file(812, met: true), on: moments.last!)
        XCTAssertTrue(last.marks.allSatisfy { $0 == nil })
    }

    func testMessage() {
        let good: [String: Any] = ["day": "2026-12-30", "words": 391, "goal": 750, "next": 800, "met": false, "streak": 412, "days": days]
        let read = Wordhoard.TodayFile(good)
        XCTAssertEqual([read?.words, read?.nextGoal, read?.streak], [391, 800, 412])
        for (key, value) in ["day": "today", "words": -1, "goal": 0, "next": true, "met": "yes", "streak": 0.5, "days": "012", "other": 1] as [String: Any] {
            var odd = good
            odd[key] = value
            XCTAssertEqual(Wordhoard.TodayFile(odd) == nil, key != "other", key)
        }
        XCTAssertNil(Wordhoard.TodayFile(good.merging(["days": String(repeating: "x", count: 34)]) { $1 }))
    }

    func testMessageAboutTheRest() {
        let good: [String: Any] = ["day": "2026-12-30", "words": 391, "goal": 750, "next": 800, "met": false, "streak": 412, "days": days,
                                   "year": Array(repeating: 7, count: 370), "book": ["title": "The Salt Road", "words": 48_210, "goal": 80_000, "icon": "AAEC"] as [String: Any],
                                   "badges": ["earned": [["id": 3, "name": "Swallow"]], "count": 1, "total": 68, "next": ["id": 4, "name": "Kingfisher"], "progress": 0.5, "left": "7 of 14 days"] as [String: Any]]
        let read = Wordhoard.TodayFile(good)
        XCTAssertEqual(read?.year?.count, 370)
        XCTAssertEqual([read?.book?.words, read?.book?.goal, read?.book?.icon?.count], [48_210, 80_000, 3])
        XCTAssertEqual([read?.badges?.earned.first?.name, read?.badges?.next?.name, read?.badges?.left], ["Swallow", "Kingfisher", "7 of 14 days"])
        for (key, value) in ["year": [1, 2], "book": ["title": 5], "badges": ["earned": [], "count": 3, "total": 1] as [String: Any]] as [String: Any] {
            XCTAssertNil(Wordhoard.TodayFile(good.merging([key: value]) { $1 }), key)
        }
    }

    // While the lock is on, the file has no title, also right after it was turned on.
    func testLockHidesTheTitle() throws {
        let url = folder.appending(component: "today.json")
        var hidden = false, drawn = 0
        let news = WidgetNews(url: url, redraw: { drawn += 1 }, hidden: { hidden })
        var day = Wordhoard.TodayFile(day: "2026-12-30", words: 3, goal: 750, met: false, streak: 0, days: days, nextGoal: 750)
        day.book = .init(title: "The Salt Road", words: 48_210, icon: Data([1]))
        day.badges = .init(earned: [], count: 0, total: 68, progress: 0, left: "")
        XCTAssertTrue(news.update(day))
        XCTAssertEqual(try TodayFile.read(url).book?.title, "The Salt Road")
        hidden = true
        news.locked()
        XCTAssertEqual(try TodayFile.read(url).book, .init(title: "", words: 48_210))
        news.paint("cream")
        day.words = 4
        day.badges = nil
        XCTAssertTrue(news.update(day))
        XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains("Salt"))
        // What the page doesn't know yet stays.
        XCTAssertEqual(try TodayFile.read(url).badges?.total, 68)
        news.left()
        XCTAssertEqual(drawn, 1)
        hidden = false
        news.returned()
        news.locked()
        XCTAssertEqual(try TodayFile.read(url).book?.title, "The Salt Road")
        XCTAssertEqual(try TodayFile.read(url).paper, "cream")
    }

    // Typed words reach the file, and leaving draws the widgets once. No writing is in it.
    func testPageWritesTheFile() async throws {
        let url = folder.appending(component: "today.json")
        var drawn = 0
        let news = WidgetNews(url: url) { drawn += 1 }
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock, widgets: news) { service }
        try await show(controller)
        try await wait(for: "the page") { controller.web?.isReady == true }
        let web = try XCTUnwrap(controller.web)
        try await waitForEditor(web)
        _ = try await call(web, "document.documentElement.dataset.theme = 'cream'; document.querySelector('#editor').insertText('Fog on the quay.'); return ''")
        try await wait(for: "the words") { (try? TodayFile.read(url))?.words == 4 }
        try await wait(for: "the paper") { (try? TodayFile.read(url))?.paper == "cream" }
        XCTAssertEqual(drawn, 0)
        _ = try await call(web, "document.querySelector('#editor').insertText(' tide'.repeat(750)); return ''")
        controller.leave()
        try await wait(for: "new widgets") { drawn == 1 }
        let file = try TodayFile.read(url)
        XCTAssertEqual([file.words, file.goal, file.streak], [754, 750, 0])
        XCTAssertTrue(file.met)
        XCTAssertEqual(file.days, String(repeating: "0", count: 34))
        XCTAssertEqual(file.year, Array(repeating: 0, count: 370))
        XCTAssertNil(file.book)
        try await wait(for: "the badges") { (try? TodayFile.read(url))?.badges?.earned.contains { $0.name == "The nest" } == true }
        let text = try String(contentsOf: url, encoding: .utf8)
        XCTAssertFalse(text.contains("Fog") || text.contains("tide"))
        // Nothing new, so nothing is drawn.
        controller.returned()
        controller.leave()
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(drawn, 1)
        // Words that arrive after leaving can't wait.
        _ = try await call(web, "document.querySelector('#editor').insertText(' late'); return ''")
        try await wait(for: "the last words") { drawn == 2 }
        // Back before the save was over. The widgets wait until the writer leaves again.
        controller.returned()
        _ = try await call(web, "document.querySelector('#editor').insertText(' and later'); return ''")
        controller.leave()
        controller.returned()
        try await wait(for: "the words") { (try? TodayFile.read(url))?.words == 757 }
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(drawn, 2)
        controller.leave()
        try await wait(for: "the widgets") { drawn == 3 }
    }

    // A full or missing disk. The writing is saved all the same, and the next change tries again.
    func testFileThatCantBeWritten() async throws {
        let place = folder.appending(component: "Group"), url = place.appending(component: "today.json")
        var drawn = 0
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock, widgets: WidgetNews(url: url) { drawn += 1 }) { service }
        try await show(controller)
        try await wait(for: "the page") { controller.web?.isReady == true }
        let web = try XCTUnwrap(controller.web)
        try await waitForEditor(web)
        _ = try await call(web, "document.querySelector('#editor').insertText('Fog on the quay.'); return ''")
        let saved = await web.flush()
        XCTAssertTrue(saved)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        controller.leave()
        try await wait(for: "the widgets") { drawn == 1 }
        XCTAssertEqual(try TodayFile.read(url).words, 4)
    }

    // What a tapped widget sends. "manuscript" opens the one that Today offers to continue.
    func testTapsOpenTheirPage() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        func page() async throws -> String { try await call(web, "return document.querySelector('nav [aria-current]')?.dataset.go ?? ''") }
        _ = try await call(web, "window.wordhoard.go('library'); return ''")
        try await wait(for: "the library") { try await page() == "library" }
        try controller.open("today")
        try await wait(for: "today") { try await call(web, "return String(!!document.querySelector('#editor'))") == "true" }
        _ = try await call(web, "window.wordhoard.go('library'); return ''")
        try await wait(for: "the library") { try await page() == "library" }
        // Without a manuscript there is still today's page.
        try controller.open("manuscript")
        try await wait(for: "today") { try await call(web, "return String(!!document.querySelector('#editor'))") == "true" }
    }

    // The idea is above a day longer than the screen. After unlocking, the keyboard
    // comes back once the page has it, and the page must not go back to the cursor.
    func testIdeaStaysInSight() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.focus(); ed.insertText('Nobody had lit the lamp, and nobody said so.\\n\\n'.repeat(60)); return ''")
        func seen(_ thing: String) async throws -> Bool {
            try await call(web, "const box = \(thing); return String(!!box && box.top >= 0 && box.bottom <= innerHeight)") == "true"
        }
        let idea = "document.querySelector('#pinned .pin')?.getBoundingClientRect()", cursor = "document.querySelector('#editor').caretRect()"
        let prompt = try XCTUnwrap(Ideas.all(in: try plugin()).first)
        try controller.open("idea", id: String(prompt.id))
        try await wait(for: "the idea") { try await seen(idea) }
        let text = try await call(web, "return document.querySelector('#pinned span').textContent")
        XCTAssertEqual(text, prompt.text)
        for _ in 0..<3 {
            _ = try await call(web, "document.querySelector('#editor').focus(); window.dispatchEvent(new Event('resize')); return ''")
            try await Task.sleep(for: .milliseconds(200))
            let still = try await seen(idea)
            XCTAssertTrue(still)
        }
        // From the next key on, the cursor is what matters again.
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.dispatchEvent(new KeyboardEvent('keydown', {key:'a', bubbles:true})); ed.insertText('a'); window.dispatchEvent(new Event('resize')); return ''")
        try await wait(for: "the cursor", seconds: 10) { try await seen(cursor) }
    }

    // A manuscript, with its icon drawn for the widget.
    func testManuscriptReachesTheFile() async throws {
        let url = folder.appending(component: "today.json")
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock, widgets: WidgetNews(url: url) {}) { service }
        try await show(controller)
        try await wait(for: "the page") { controller.web?.isReady == true }
        let web = try XCTUnwrap(controller.web)
        try await waitForEditor(web)
        _ = try await call(web, "window.wordhoard.go('library'); return ''")
        try await wait(for: "the library") { try await self.call(web, "return String(!!document.querySelector('[data-action=new]'))") == "true" }
        _ = try await call(web, "document.querySelector('[data-action=new]').click(); return ''")
        try await wait(for: "the dialog") { try await self.call(web, "return String(!!document.querySelector('#modal[open] #create #title'))") == "true" }
        _ = try await call(web, "document.querySelector('#title').value = 'The Salt Road'; document.querySelector('#create').requestSubmit(); return ''")
        try await wait(for: "the manuscript") { (try? TodayFile.read(url))?.book?.title == "The Salt Road" }
        try await wait(for: "its icon") { (try? TodayFile.read(url))?.book?.icon != nil }
        let icon = try XCTUnwrap(TodayFile.read(url).book?.icon.flatMap(UIImage.init))
        XCTAssertEqual([icon.size.width, icon.size.height], [120, 120])
        add(XCTAttachment(image: icon))
    }

    private func plugin() throws -> Bundle { try XCTUnwrap(Bundle.main.builtInPlugInsURL.flatMap { Bundle(url: $0.appending(component: "WordhoardWidgets.appex")) }) }
    func testWidgetsAreInTheApp() throws {
        let plugin = try plugin()
        for id in 0..<68 { XCTAssertNotNil(plugin.url(forResource: String(id), withExtension: "heic", subdirectory: "art"), "\(id)") }
        let app = Bundle.main
        for key in ["WordhoardGroup", "CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"] {
            XCTAssertEqual(plugin.object(forInfoDictionaryKey: key) as? String, app.object(forInfoDictionaryKey: key) as? String, key)
        }
        XCTAssertEqual(plugin.bundleIdentifier, (app.bundleIdentifier ?? "") + ".widgets")
        XCTAssertNotNil(TodayFile.url())
        for font in try XCTUnwrap(plugin.object(forInfoDictionaryKey: "UIAppFonts") as? [String]) {
            XCTAssertNotNil(plugin.url(forResource: font, withExtension: nil), font)
        }
    }

    // The other widgets: a new writer, one after a month, one with a full year, and days away.
    func testPicturesOfTheOthers() throws {
        let plugin = try plugin(), before = BadgeArt.bundle
        BadgeArt.bundle = plugin
        defer { BadgeArt.bundle = before }
        for font in try XCTUnwrap(plugin.object(forInfoDictionaryKey: "UIAppFonts") as? [String]) {
            CTFontManagerRegisterFontsForURL(try XCTUnwrap(plugin.url(forResource: font, withExtension: nil)) as CFURL, .process, nil)
        }
        let names: [String] = ["The nest", "Hatchling", "Robin", "Swallow", "Kingfisher"]
        func full(_ words: Int, met: Bool = false, streak: Int, known: Int, title: String?, goal: Int? = nil, earned: [Int]) -> TodayFile {
            var day = file(words, streak: streak, met: met)
            let counts: [Int] = [812, 0, 391, 1204, 760, 90, 2210, 755, 803, 0, 640, 980, 1500, 770]
            day.year = (0..<370).map { (i: Int) -> Int in i < 370 - known ? 0 : counts[(i * 5 + i / 9) % 14] }
            day.book = title.map { .init(title: $0, words: 48_210, goal: goal) }
            day.badges = .init(earned: earned.map { .init(id: $0, name: names[$0 % 5]) }, count: earned.count, total: 68, next: .init(id: 50, name: "Workhorse"), progress: 0.4, left: "4 of 10 hours")
            return day
        }
        // The sizes of a pad and the unknown days are in here too.
        let now = date("2026-12-30"), year = full(812, met: true, streak: 90, known: 370, title: "What the Lighthouse Keeper’s Daughter Knew", earned: Array(0..<9))
        let states = [Today(nil, on: now), Today(full(0, streak: 0, known: 0, title: nil, earned: []), on: now), Today(full(391, streak: 12, known: 35, title: "The Salt Road", goal: 80_000, earned: [3]), on: now),
                      Today(year, on: now), Today(full(20_391, met: true, streak: 400, known: 370, title: "", goal: 50_000, earned: [1, 2]), on: now), Today(year, on: date("2027-01-04")),
                      Today(full(812, met: true, streak: 30, known: 200, title: "The Salt Road", earned: Array(0..<5)), on: now), Today(full(90, streak: 30, known: 200, title: "The Salt Road", earned: Array(0..<8)), on: now)]
        let ideas = Ideas.all(in: plugin), long = try XCTUnwrap(ideas.max { $0.text.count < $1.text.count })
        for (suffix, small, wide, tall) in [("", 170.0, 364.0, 382.0), ("-se", 141.0, 292.0, 311.0)] {
            for (name, paper, scheme) in [("day", Paper.day, ColorScheme.light), ("cream", .cream, .light), ("night", .night, .dark), ("glass", .glass, .dark)] {
                let plain = name == "glass", ground = AnyView(plain ? Color(white: 0.35) : paper.paper)
                func cell(_ face: some View, _ width: Double, _ height: Double, _ back: AnyView? = nil) -> some View {
                    face.padding(16).frame(width: width, height: height).background { plain ? ground : back ?? ground }.clipShape(RoundedRectangle(cornerRadius: 22))
                }
                let sheet = VStack(spacing: 10) {
                    ForEach(Array(states.enumerated()), id: \.offset) { i, today in
                        let idea = Ideas.pick(ideas, topic: nil, limit: 90, on: now, turns: i)
                        HStack(spacing: 10) {
                            cell(MoonFace(today: today, sky: !plain, plain: plain), small, small, AnyView(Sky(today: today, wide: false)))
                            cell(MoonFace(today: today, sky: !plain, plain: plain), wide, small, AnyView(Sky(today: today, wide: true)))
                            cell(WeekFace(today: today, size: .small, paper: paper), small, small)
                            cell(WeekFace(today: today, size: .medium, paper: paper), wide, small)
                            cell(YearFace(today: today, large: false, paper: paper), wide, small)
                            cell(ShelfFace(today: today, large: false, paper: paper, plain: plain), wide, small)
                        }
                        HStack(spacing: 10) {
                            cell(BadgesFace(badges: today.badges, size: .small, paper: paper), small, small)
                            cell(BadgesFace(badges: today.badges, size: .medium, paper: paper), wide, small)
                            cell(BookFace(book: today.book, medium: false, paper: paper, plain: plain), small, small, AnyView(Cover(cloth: BookFace.cloth(today.book))))
                            cell(BookFace(book: today.book, medium: true, paper: paper, plain: plain), wide, small)
                            cell(IdeaFace(idea: idea, size: .small, plain: plain) { Shuffle() }, small, small, AnyView(IdeaFace<EmptyView>.ground))
                            cell(IdeaFace(idea: long, size: .medium, plain: plain) { Shuffle() }, wide, small, AnyView(IdeaFace<EmptyView>.ground))
                        }
                        HStack(spacing: 10) {
                            cell(YearFace(today: today, large: true, paper: paper), wide, tall)
                            cell(ShelfFace(today: today, large: true, paper: paper, plain: plain), wide, tall)
                            cell(BadgesFace(badges: today.badges, size: .large, paper: paper), wide, tall)
                            cell(IdeaFace(idea: long, size: .large, plain: plain) { Shuffle() }, wide, tall, AnyView(IdeaFace<EmptyView>.ground))
                        }
                    }
                }
                .padding(12).background(Color(white: 0.6)).environment(\.colorScheme, scheme)
                let renderer = ImageRenderer(content: sheet)
                renderer.scale = 1
                let picture = try XCTUnwrap(renderer.uiImage)
                guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { continue }
                try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
                try picture.pngData()?.write(to: URL(filePath: folder).appending(component: "others-\(name)\(suffix).png"))
            }
        }
    }

    // Every size and look, with text of three sizes. PICTURES keeps them.
    func testPictures() throws {
        let plugin = try plugin()
        for font in try XCTUnwrap(plugin.object(forInfoDictionaryKey: "UIAppFonts") as? [String]) {
            CTFontManagerRegisterFontsForURL(try XCTUnwrap(plugin.url(forResource: font, withExtension: nil)) as CFURL, .process, nil)
        }
        // The names the widgets ask for. A wrong one silently gives another typeface.
        for family in ["Wordhoard Serif", sansName] { XCTAssertFalse(UIFont.fontNames(forFamilyName: family).isEmpty, "\(family): \(UIFont.familyNames)") }
        let now = date("2026-12-30")
        let states: [Today] = [Today(file(0), on: now), Today(file(391), on: now), Today(file(812, met: true), on: now), Today(file(203, streak: 412), on: now),
                               Today(file(12_345, streak: 411, met: true), on: now), Today(file(140, goal: 200, streak: 0), on: now), Today(file(812, met: true), on: date("2027-01-03"))]
        let looks: [(Paper, Color, ColorScheme)] = [(.day, Paper.day.paper, .light), (.cream, Paper.cream.paper, .light), (.night, Paper.night.paper, .dark), (.glass, Color(white: 0.35), .dark)]
        // The smallest iPhone and a large one.
        let sizes: [(String, TodayFace.Size, CGFloat, CGFloat, CGFloat)] = [
            ("small-se", .small, 141, 141, 16), ("small", .small, 170, 170, 16), ("medium-se", .medium, 292, 141, 16), ("medium", .medium, 364, 170, 16),
            ("large-se", .large, 292, 311, 16), ("large", .large, 364, 382, 16), ("circle", .circle, 72, 72, 0), ("lines", .lines, 160, 72, 0), ("line", .line, 234, 26, 0)]
        for (name, size, width, height, margin) in sizes {
            for (text, type) in [("", DynamicTypeSize.large), ("-text-xl", .xxxLarge), ("-text-max", .accessibility5)] {
                let sheet = VStack(spacing: 10) {
                    ForEach(Array(looks.enumerated()), id: \.offset) { _, look in
                        HStack(spacing: 10) {
                            ForEach(Array(states.enumerated()), id: \.offset) { _, today in
                                TodayFace(today: today, size: size, paper: look.0).padding(margin).frame(width: width, height: height)
                                    .background(look.1, in: RoundedRectangle(cornerRadius: margin * 1.4)).environment(\.colorScheme, look.2)
                            }
                        }
                    }
                }
                .padding(12).background(Color(white: 0.6)).dynamicTypeSize(type)
                let renderer = ImageRenderer(content: sheet)
                renderer.scale = 2
                let picture = try XCTUnwrap(renderer.uiImage)
                guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { continue }
                try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
                try picture.pngData()?.write(to: URL(filePath: folder).appending(component: "widget-\(name)\(text).png"))
            }
        }
    }
}
