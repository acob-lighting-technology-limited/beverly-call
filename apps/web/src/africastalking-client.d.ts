/** The carrier's browser SDK ships no types. Only what stores/softphone.ts uses. */
interface AtClient {
  on(event: string, handler: (params?: { from?: string }) => void, capture?: boolean): void
  call(to: string): void
  answer(): void
  hangup(): void
  mute(): void
  unmute(): void
  hold(): void
  unhold(): void
  dtmf(digit: string): void
  destroy?(): void
}

declare module 'africastalking-client' {
  const Africastalking: { Client: new (token: string) => AtClient }
  export default Africastalking
  export const Client: new (token: string) => AtClient
}
