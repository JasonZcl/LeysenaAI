// The model suggests an operation. Only a user's checked IDs are submitted.
export function scheduleCandidates<T extends { delivery?: string }>(
  jobs: T[],
  chat: string,
  mode: "list" | "bind" | "remove",
) {
  if (mode !== "remove") return jobs;
  return chat ? jobs.filter((job) => job.delivery === chat) : [];
}
