export type Envelope<T> = {
  schema: "codeview/v1";
  command: string;
  status: number;
  data: T;
};

export function makeEnvelope<T>(command: string, status: number, data: T): Envelope<T> {
  return { schema: "codeview/v1", command, status, data };
}
