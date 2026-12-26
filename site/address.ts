// The address on the Privacy and Support pages, forwarded to Simon. This is
// the only place it is written.
export const supportAddress: string = 'support@simonilincev.com'

export function isAddress(text: string) {
  return /^[\w.+-]+@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i.test(text) &&
    !/[@.](?:example\.\w+|example|test|invalid|localhost)$/i.test(text)
}

// The pages say {{support}} wherever the address goes.
export function fillAddress(html: string) { return html.replaceAll('{{support}}', supportAddress) }
