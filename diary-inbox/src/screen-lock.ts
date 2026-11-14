export interface ScreenLock {
  isAvailable(): boolean;
  enroll(): Promise<string | null>;
  authorize(recoveryId: string): Promise<string | null>;
  consume(recoveryId: string, authorization: string): Promise<boolean>;
  forget(recoveryId: string): Promise<void>;
}
