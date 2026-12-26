interface Window {
  wordhoard?: {
    flush(): Promise<boolean>
    command?(name: string): void
    go?(page: string): void
    open?(place: {day?: string, project?: string, chapter?: string, pos?: number}): void
  }
}
