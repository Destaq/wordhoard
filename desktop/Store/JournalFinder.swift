import Foundation

// The screens and Apple's folder window. Tests answer in their place.
@MainActor
protocol JournalDialogs: AnyObject {
    func ask(_ screen: JournalScreen) async -> JournalScreen.Choice
    func folder(near: URL) async -> URL?  // nil when the person cancels
    func checking()
}

@MainActor
struct OpenedJournal {
    let service: WebService
    let journal: KnownJournal
    // Keep the permission as long as the journal is open. Each save opens the
    // files again.
    let release: () -> Void
}

// Finds the journal to open, and asks when that isn't clear. Nothing in a
// folder changes until the person has chosen it and JournalCheck has read it.
@MainActor
struct JournalFinder {
    let folder: JournalFolder
    let dialogs: any JournalDialogs
    let publicRoot: URL
    var syncs = false
    var starting = true

    private struct Candidate {
        let url: URL
        let found: FoundJournal
        let release: () -> Void
    }

    // Returns nil when the person would rather quit.
    func start() async -> OpenedJournal? {
        let current = folder.current
        if let current, current.permission != nil { return await reopen(current) }
        if folder.lostTrack {
            return await talk(.forgotten(folder.old == .there ? name(folder.place.old) : nil, hasOwn: folder.hasOwn))
        }
        if current != nil || folder.hasOwn {
            return folder.offersOld ? await talk(.second(name(folder.place.old))) : await openOwn()
        }
        switch folder.old {
        case .none: return await openOwn()
        case .there: return await talk(.found(name(folder.place.old), starting: true))
        case .away(let place): return await talk(.away(JournalFolder.short(place)))
        case .unknown: return await talk(.unsure(name(folder.place.old)))
        }
    }

    // From Settings, while a journal is open.
    func another(_ key: String?) async -> OpenedJournal? {
        if key == JournalFolder.oldKey { return await talk(.found(name(folder.place.old), starting: false)) }
        if key == JournalFolder.ownKey { return await openOwn() }
        if let key, let journal = folder.known(key) { return await reopen(journal) }
        return await talk(.elsewhere)
    }

    private func name(_ url: URL) -> String { JournalFolder.short(url.path) }

    private func lostScreen(_ problem: JournalProblem, _ journal: KnownJournal) -> JournalScreen {
        .lost(problem, JournalFolder.short(journal.path), own: journal.permission == nil, canStart: folder.canStartOwn,
              hasOwn: folder.hasOwn, starting: starting)
    }

    private func reopen(_ journal: KnownJournal) async -> OpenedJournal? {
        do { return try await tryAgain(journal) } catch { return await talk(lost: journal, because: JournalProblem(error)) }
    }

    private func tryAgain(_ journal: KnownJournal, connect: Bool = false) async throws -> OpenedJournal {
        dialogs.checking()
        let candidate = try await check(folder.find(journal, connect: connect))
        // A folder can be replaced by one with the same name. The app's own has
        // no ID yet when nothing is known about it.
        guard journal.id.isEmpty || candidate.found.id == journal.id else {
            candidate.release()
            throw JournalProblem.different
        }
        return try await open(candidate, as: journal.key)
    }

    // What the app knows of its own journal, which may be only where it belongs.
    private var ownJournal: KnownJournal {
        folder.known(JournalFolder.ownKey) ?? KnownJournal(key: JournalFolder.ownKey, id: "", path: folder.place.own.path)
    }

    private func openOwn() async -> OpenedJournal? {
        // Never start over in silence when the app had one here before.
        if folder.known(JournalFolder.ownKey) != nil || folder.hasTraceOfOwn { return await reopen(ownJournal) }
        do { return try await startOwn() } catch { return await talk(lost: ownJournal, because: JournalProblem(error)) }
    }

    private func startOwn() async throws -> OpenedJournal {
        let own = folder.place.own, root = publicRoot, syncs = syncs
        // Whatever is left of a journal there says more than a failed start.
        if folder.hasTraceOfOwn { return try await tryAgain(ownJournal) }
        let service = try await Task.detached { try WebService(home: own, publicRoot: root, syncs: syncs) }.value
        return OpenedJournal(service: service, journal: KnownJournal(key: JournalFolder.ownKey, id: try service.journal.journalID, path: own.path, version: folder.place.version),
                             release: {})
    }

    private func check(_ url: URL) async throws -> Candidate {
        try folder.place.refuse(url)
        dialogs.checking()
        let scoped = url.startAccessingSecurityScopedResource()
        let release = { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            return Candidate(url: url, found: try await Task.detached { try JournalCheck.look(in: url) }.value, release: release)
        } catch {
            release()
            throw error
        }
    }

    // The question can stay on screen for hours. Look once more, and open only
    // the journal that the person has said yes to.
    private func recheck(_ candidate: Candidate) async throws -> Candidate {
        let url = candidate.url
        dialogs.checking()
        do {
            let found = try await Task.detached { try JournalCheck.look(in: url) }.value
            guard candidate.found.id == nil || found.id == candidate.found.id else { throw JournalProblem.different }
            return Candidate(url: url, found: found, release: candidate.release)
        } catch {
            candidate.release()
            throw error
        }
    }

    private func open(_ candidate: Candidate, as key: String) async throws -> OpenedJournal {
        do {
            let permission: Data?
            do { permission = try folder.permission(for: candidate.url) } catch {
                // The old one still works, or the app wouldn't be here.
                guard let saved = folder.known(key)?.permission else { throw error }
                permission = saved
            }
            let url = candidate.url, root = publicRoot, syncs = syncs, version = folder.place.version
            // The App Store updates the app without asking it. So a new version
            // keeps a copy of the journal before it opens it for the first time.
            let isNew = !version.isEmpty && folder.known(key)?.version != version && candidate.found.pages + candidate.found.manuscripts > 0
            dialogs.checking()
            let service = try await Task.detached {
                if isNew { try? Journal.copy(in: url, before: version) }
                return try WebService(home: url, publicRoot: root, syncs: syncs, mustExist: true)
            }.value
            let id = try service.journal.journalID
            guard candidate.found.id == nil || candidate.found.id == id else { throw JournalProblem.different }
            let journal = KnownJournal(key: permission == nil ? JournalFolder.ownKey : key, id: id,
                                       path: url.path, permission: permission, changed: candidate.found.changed, version: version)
            return OpenedJournal(service: service, journal: journal, release: candidate.release)
        } catch {
            candidate.release()
            throw error
        }
    }

    // The remembered journals with the same ID, split into the one in this
    // folder and all others. A copy has the same ID too, so it never takes the
    // place of the journal it was made from.
    private func related(to candidate: Candidate) async -> (this: KnownJournal?, others: [KnownJournal]) {
        var this: KnownJournal?, others: [KnownJournal] = []
        for journal in folder.journals where !journal.id.isEmpty && journal.id == candidate.found.id {
            if this == nil, await folder.leads(journal, to: candidate.url) { this = journal } else { others.append(journal) }
        }
        return (this, others)
    }

    private func note(_ candidate: Candidate, lost: KnownJournal?, because problem: JournalProblem?) async -> JournalScreen.Note? {
        if let lost, !lost.id.isEmpty, candidate.found.id != lost.id { return .differentFromLast }
        let (this, others) = await related(to: candidate)
        // Something else is at the lost one's old place now.
        let inSight = others.first { JournalFolder.inSight($0) && !(problem == .different && $0.key == lost?.key) }
        let newest = (others + [this].compactMap(\.self)).max { $0.changed ?? 0 < $1.changed ?? 0 }
        if let newest, let last = newest.changed, last > candidate.found.changed ?? 0 {
            return .older(than: JournalFolder.short(newest.path), last, candidate.found.changed)
        }
        return inSight.map { .copy(of: JournalFolder.short($0.path)) }
    }

    private func talk(lost: KnownJournal, because problem: JournalProblem) async -> OpenedJournal? {
        await talk(lostScreen(problem, lost), lost: lost, because: problem)
    }

    private func talk(_ screen: JournalScreen, lost: KnownJournal? = nil, because problem: JournalProblem? = nil) async -> OpenedJournal? {
        var first = screen, screen = screen, problem = problem
        var chosen: URL?, candidate: Candidate?
        var saidNo = false  // To the downloaded app's journal, with it in sight.
        func drop() {
            candidate?.release()
            candidate = nil
        }
        func look(_ url: URL) async {
            drop()
            chosen = url
            do {
                if !starting, let current = folder.current, JournalFolder.same(current.path, url.path) { throw JournalProblem.alreadyOpen }
                let next = try await check(url)
                candidate = next
                screen = await .confirm(next.found, name(url), note: note(next, lost: lost, because: problem))
            } catch { screen = .problem(JournalProblem(error), name(url)) }
        }
        func fail(_ error: Error) {
            problem = JournalProblem(error)
            first = lostScreen(JournalProblem(error), lost ?? ownJournal)
            screen = first
        }
        while true {
            switch await dialogs.ask(screen) {
            case .quit:
                drop()
                return nil
            case .back:
                drop()
                chosen = nil
                screen = first
            case .choose:
                let near = chosen ?? lost.map { URL(filePath: $0.path, directoryHint: .isDirectory) } ?? folder.place.old
                // After Cancel, the same screen comes back.
                if let url = await dialogs.folder(near: near) { await look(url) }
            case .open:
                guard let ready = candidate else { screen = first; continue }
                candidate = nil
                do {
                    let ready = try await recheck(ready)
                    return try await open(ready, as: related(to: ready).this?.key ?? UUID().uuidString)
                } catch {
                    screen = .problem(JournalProblem(error), name(ready.url))
                }
            case .again:
                if let chosen { await look(chosen) }
                else if let lost {
                    do { return try await tryAgain(lost, connect: true) } catch { fail(error) }
                } else if starting { return await start() }  // The disk may be back.
                else { screen = first }
            case .separate:
                if folder.hasOwn { return await openOwn() }
                saidNo = lost == nil && folder.old == .there
                if let lost { screen = .separate(JournalFolder.short(lost.path), lost.permission == nil ? .own : .lost) }
                else { screen = saidNo ? .separate(name(folder.place.old), .old) : .separate(nil, .unknown) }
            case .keep:
                folder.keepOwn()
                return await openOwn()
            case .start:
                do {
                    let own = try await startOwn()
                    // One that was out of sight hasn't been turned down. Ask
                    // about it when it is back.
                    if saidNo { folder.keepOwn() }
                    return own
                } catch { fail(error) }
            }
        }
    }
}
