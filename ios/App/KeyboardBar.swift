import UIKit

// Stands in for WebKit's gray bar above the keyboard. It has the color of the
// page, and its buttons press the same commands as the page's own.
final class KeyboardBar: UIView, UILargeContentViewerInteractionDelegate {
    struct State: Equatable {
        var words = 0, goal = 0
        // The page's own text has the keyboard, not a field in a dialog.
        var editing = false
        var canUndo = false, canRedo = false, italic = false
        var count = true // The writer can turn off the word count.

        init() {}
        init?(_ body: [String: Any]) {
            func flag(_ name: String) -> Bool? { body[name] as? Bool }
            guard let words = body["words"] as? Int, let goal = body["goal"] as? Int, let editing = flag("editing"),
                  let canUndo = flag("canUndo"), let canRedo = flag("canRedo"), let italic = flag("italic"),
                  let dialog = flag("dialog"), let count = flag("count") else { return nil }
            (self.words, self.goal, self.editing) = (words, goal, editing && !dialog)
            (self.canUndo, self.canRedo, self.italic, self.count) = (canUndo, canRedo, italic, count)
        }
    }

    private let command: (String) -> Void
    private let row = UIStackView(), line = UIView(), count = UILabel()
    private var buttons: [String: UIButton] = [:]
    private(set) var state = State()
    private var closed: NSLayoutConstraint?

    init(command: @escaping (String) -> Void) {
        self.command = command
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 48))
        // UIKit sizes the bar from the constraints below, so it can grow with
        // the text and keep clear of the home indicator.
        autoresizingMask = .flexibleHeight
        // A larger bar would leave no room for the page. The large content
        // viewer shows the rest to anyone who needs bigger symbols.
        maximumContentSizeCategory = .accessibilityMedium
        addInteraction(UILargeContentViewerInteraction(delegate: self))

        count.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .monospacedDigitSystemFont(ofSize: 15, weight: .medium))
        count.adjustsFontForContentSizeCategory = true
        count.adjustsFontSizeToFitWidth = true
        count.minimumScaleFactor = 0.7
        count.textAlignment = .center
        count.setContentHuggingPriority(.defaultLow, for: .horizontal)
        count.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        count.showsLargeContentViewer = true

        for view in [button("undo", "Undo", "arrow.uturn.backward"), button("redo", "Redo", "arrow.uturn.forward"),
                     button("italic", "Italic", "italic"), button("scene", "Scene break", "asterisk"),
                     count, button("hide-keyboard", "Hide keyboard", "keyboard.chevron.compact.down")] {
            row.addArrangedSubview(view)
        }
        row.alignment = .fill
        for view in [row, line] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
        }
        let closed = heightAnchor.constraint(equalToConstant: 0)
        self.closed = closed
        let bottom = row.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor)
        bottom.priority = .defaultHigh // Gives way while the bar is closed.
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: topAnchor), bottom,
            row.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 6),
            row.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -6),
            row.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            line.topAnchor.constraint(equalTo: topAnchor),
            line.leadingAnchor.constraint(equalTo: leadingAnchor),
            line.trailingAnchor.constraint(equalTo: trailingAnchor),
            line.heightAnchor.constraint(equalToConstant: 0.5),
        ])
        clipsToBounds = true
        paint(.systemBackground)
        show(State())
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Created in code") }

    override var intrinsicContentSize: CGSize { .zero }

    private func button(_ name: String, _ title: String, _ symbol: String) -> UIButton {
        var look = UIButton.Configuration.plain()
        look.image = UIImage(systemName: symbol)
        look.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(textStyle: .body)
        look.contentInsets = .zero
        let button = UIButton(configuration: look, primaryAction: UIAction { [command] _ in command(name) })
        button.accessibilityLabel = title
        button.accessibilityIdentifier = name // An iPad's keyboard has a "Hide keyboard" of its own.
        button.showsLargeContentViewer = true
        button.largeContentTitle = title
        button.largeContentImage = look.image
        button.isPointerInteractionEnabled = true
        button.maximumContentSizeCategory = .extraExtraExtraLarge // The keyboard symbol fills its 44 points.
        let width = button.widthAnchor.constraint(equalToConstant: 48)
        width.priority = .defaultHigh // The narrowest phones get 44.
        NSLayoutConstraint.activate([button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44), width,
                                     button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
        buttons[name] = button
        return button
    }

    func show(_ new: State) {
        state = new
        for name in ["undo", "redo", "italic", "scene"] { buttons[name]?.isHidden = !new.editing }
        buttons["undo"]?.isEnabled = new.canUndo
        buttons["redo"]?.isEnabled = new.canRedo
        buttons["italic"]?.isSelected = new.italic
        let shown = new.editing && new.count, number = new.words.formatted()
        count.text = shown ? number : nil
        count.isAccessibilityElement = shown
        count.accessibilityLabel = new.words >= new.goal ? "\(number) words today. You reached your goal." : "\(number) of \(new.goal.formatted()) words today"
        count.largeContentTitle = count.accessibilityLabel
        count.textColor = new.words >= new.goal ? accent : ink.withAlphaComponent(0.75)
    }

    // With a hardware keyboard, the page's own dock shows the count and tools.
    var isClosed: Bool {
        get { closed?.isActive == true }
        set {
            guard newValue != isClosed else { return }
            closed?.isActive = newValue
            row.isHidden = newValue
            invalidateIntrinsicContentSize()
        }
    }

    // The two inks of style.css. The keyboard's window doesn't follow the
    // page's theme, so take light or dark from the paper itself.
    private var isDark = false
    private var ink: UIColor { isDark ? UIColor(red: 0.95, green: 0.95, blue: 0.91, alpha: 1) : UIColor(red: 0.145, green: 0.16, blue: 0.14, alpha: 1) }
    private var accent: UIColor { isDark ? UIColor(red: 0.52, green: 0.84, blue: 0.67, alpha: 1) : UIColor(red: 0.14, green: 0.43, blue: 0.31, alpha: 1) }
    func paint(_ paper: UIColor) {
        let color = paper.resolvedColor(with: traitCollection)
        backgroundColor = color
        isDark = color.isDark
        overrideUserInterfaceStyle = isDark ? .dark : .light
        tintColor = ink
        line.backgroundColor = ink.withAlphaComponent(0.15)
        show(state)
    }
}

extension UIColor {
    var isDark: Bool {
        var white: CGFloat = 1
        return getWhite(&white, alpha: nil) && white < 0.5
    }
}
