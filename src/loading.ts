// Badges also run in a worker, so keep this free of the DOM.
export const loading = (message: string, small = false) =>
  `<div class="loading${small ? ' small' : ''}" role="status"><span class="emblem" aria-hidden="true"></span><p>${message}</p></div>`
