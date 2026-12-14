<script lang="ts">
  let { name, size = 17 }: { name: string; size?: number } = $props()
  const paths: Record<string, string> = {
    paw: 'M6 17c0-2 3-7 6-7s6 5 6 7c0 5-4 2-6 2s-6 3-6-2Z M5 9a1.5 2 0 1 1-3 0 1.5 2 0 0 1 3 0 M10 5a1.5 2 0 1 1-3 0 1.5 2 0 0 1 3 0 M17 5a1.5 2 0 1 1-3 0 1.5 2 0 0 1 3 0 M22 9a1.5 2 0 1 1-3 0 1.5 2 0 0 1 3 0',
    heart: 'M12 21 3.7 12A5.4 5.4 0 0 1 12 5.2 5.4 5.4 0 0 1 20.3 12Z',
    feed: 'M3 12h18l-2 7H5z M6 12a3 3 0 0 1 3-4 3.2 3.2 0 0 1 6 0 3 3 0 0 1 3 4 M6 21h12',
    ball: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M4 8a9 9 0 0 1 12 12 M8 4a9 9 0 0 0 12 12',
    people: 'M10 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M20 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M2 19v-1a5 5 0 0 1 10 0v1 M12 19v-1a5 5 0 0 1 10 0v1',
    locate: 'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M12 2v3m0 14v3M2 12h3m14 0h3',
    camera: 'M4 7h3l2-3h6l2 3h3v13H4z M16 13a4 4 0 1 0-8 0 4 4 0 1 0 8 0',
    route: 'M7 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M7 6h10a3 3 0 0 1 0 6H7a3 3 0 0 0 0 6h10 M21 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
    movie: 'M3 4h18v16H3z M3 8h18 M8 4 6 8 M14 4l-2 4 M20 4l-2 4 M10 11l5 3-5 3z',
    help: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18z M9.5 9a2.5 2.5 0 0 1 5 .3c0 2-2.5 2.3-2.5 4.2 M12 16.5h.01',
    close: 'm6 6 12 12 M18 6 6 18',
    report:'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
    stats:'M3 20h18 M6 16v-5 M12 16V4 M18 16V8',
    palette: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4c-.8-.8-.3-2.6 1.2-2.6h2.1c2.1 0 3.3-1.4 3.3-3.5C21 6.8 17 3 12 3z M7 10h.3 M10 7h.3 M14 7h.3 M17 10h.3',
    panel: 'M3 4h18v16H3z M9 4v16',
    plus: 'M12 4v16 M4 12h16',
    search: 'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    settings:
      'M12 8a4 4 0 1 0 .1 0 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2',
    moon: 'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12z',
    sun: 'M12 7a5 5 0 1 0 .1 0 M12 1v3 M12 20v3 M1 12h3 M20 12h3',
    back: 'm15 5-7 7 7 7',
    edit: 'm5 16 11-11 3 3L8 19l-4 1z',
    delete: 'M4 6h16 M9 6V3h6v3 M7 8l1 13h8l1-13',
  }
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"><path d={paths[name]} /></svg
>
