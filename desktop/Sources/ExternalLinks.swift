import WebKit

func shouldOpenExternally(_ url: URL, navigationType: WKNavigationType) -> Bool {
    switch url.scheme?.lowercased() {
    case "http", "https": return url.host?.isEmpty == false
    case "mailto":
        guard navigationType == .linkActivated,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.host == nil, parts.fragment == nil,
              let decoded = url.absoluteString.removingPercentEncoding,
              decoded.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
        // Check the decoded recipients as well as the scheme. Don't forward
        // arbitrary mail headers or client-specific commands to another app.
        func addresses(_ value: String) -> Bool {
            value.split(separator: ",", omittingEmptySubsequences: false).allSatisfy {
                let parts = $0.split(separator: "@", omittingEmptySubsequences: false)
                guard parts.count == 2, parts[0].wholeMatch(of: /[\w+!%'-]+(?:\.[\w+!%'-]+)*/) != nil else { return false }
                let labels = parts[1].split(separator: ".", omittingEmptySubsequences: false)
                return labels.count > 1 && labels.allSatisfy {
                    $0.wholeMatch(of: /[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?/) != nil
                }
            }
        }
        guard addresses(parts.path) else { return false }
        for field in parts.queryItems ?? [] {
            switch field.name.lowercased() {
            case "subject", "body": continue
            case "cc", "bcc": if !addresses(field.value ?? "") { return false }
            default: return false
            }
        }
        return true
    default: return false
    }
}
