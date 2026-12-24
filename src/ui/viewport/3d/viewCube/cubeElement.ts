// The DOM cube and the in-Canvas sync meet here: the element is written directly on each rendered frame (no React state per frame).

let element: HTMLElement | null = null;
let last = '';

export function registerCube(next: HTMLElement | null): void {
  element = next;
  if (element !== null) element.style.transform = last;
}

export function orientCube(transform: string): void {
  last = transform;
  if (element !== null) element.style.transform = transform;
}
