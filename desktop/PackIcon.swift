import Foundation

// Fallback for iconutil. ICNS stores the original PNGs in tagged chunks
// whose big-endian lengths include their own eight-byte headers.
func chunk(_ tag: String, _ data: Data) -> Data {
    var result = Data(tag.utf8)
    withUnsafeBytes(of: UInt32(data.count + 8).bigEndian) { result.append(contentsOf: $0) }
    result.append(data)
    return result
}

let folder = URL(filePath: CommandLine.arguments[1])
var images = Data()
for (size, normal, retina) in [(16, "icp4", "ic11"), (32, "icp5", "ic12"),
                               (128, "ic07", "ic13"), (256, "ic08", "ic14"), (512, "ic09", "ic10")] {
    for (tag, scale) in [(normal, ""), (retina, "@2x")] {
        let file = folder.appending(component: "icon_\(size)x\(size)\(scale).png")
        images.append(chunk(tag, try Data(contentsOf: file)))
    }
}
try chunk("icns", images).write(to: URL(filePath: CommandLine.arguments[2]))
