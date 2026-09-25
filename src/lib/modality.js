// was the last thing the person did a key press or a pointer (touch, mouse)? a sheet opened from the keyboard gets
// focus handed back to what opened it; one opened by a tap doesn't, so the row isn't left looking pressed on a phone
let last = 'pointer'
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => { if (!e.metaKey && !e.altKey && !e.ctrlKey) last = 'keyboard' }, true)
  window.addEventListener('pointerdown', () => { last = 'pointer' }, true)
}
export const lastInput = () => last
