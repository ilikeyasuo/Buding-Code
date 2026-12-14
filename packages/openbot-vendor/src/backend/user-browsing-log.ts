export interface UserBrowsingStep {
  at: number;
  kind: "page" | "click";
  host: string;
  path: string;
  title?: string;
  name?: string;
  role?: string;
}
