declare module "qz-tray" {
  type PrintEvent = { printerName: string; eventType: string; statusText: string; message?: string };
  const qz: {
    api: { getVersion(): Promise<string>; setSha256Type(hash: (payload: string) => string | Promise<string>): void };
    security: {
      setCertificatePromise(handler: (resolve: (value: string) => void, reject: (error: unknown) => void) => void, options: { rejectOnFailure: boolean }): void;
      setSignatureAlgorithm(algorithm: string): void;
      setSignaturePromise(handler: (digest: string) => (resolve: (value: string) => void, reject: (error: unknown) => void) => void): void;
    };
    websocket: {
      isActive(): boolean;
      connect(options?: { host: string[]; usingSecure: boolean }): Promise<void>;
      disconnect(): Promise<void>;
    };
    printers: {
      find(): Promise<string[]>;
      setPrinterCallbacks(handler: (event: PrintEvent) => void): void;
      startListening(printer: string): Promise<void>;
      getStatus(): Promise<void>;
      stopListening(): Promise<void>;
    };
    configs: { create(name: string, options: object): object };
    print(config: object, data: object[]): Promise<void>;
  };
  export default qz;
}
