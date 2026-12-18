import { twMerge } from 'tailwind-merge'

export type ClassValue = string | false | null | undefined | ClassValue[]

/** 合并 Tailwind 类名（后面的冲突类覆盖前面的）。 */
export function cx(...inputs: ClassValue[]): string {
  const flat: string[] = []
  const walk = (value: ClassValue): void => {
    if (!value) return
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    flat.push(value)
  }
  inputs.forEach(walk)
  return twMerge(flat.join(' '))
}
