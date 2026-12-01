import { useEffect, useState, type FormEvent } from "react";
import type { CompanyPostView, CompanyView } from "@joese/contracts";
import { centralRequest } from "../../../../shared/central-client";
type CompanyChoice = Pick<CompanyView, "id" | "ticker" | "name" | "canPublish">;
function useCompanies<T extends CompanyChoice = CompanyView>(path = "/companies") {
  const [companies, setCompanies] = useState<T[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try {
      setCompanies(await centralRequest("member", path));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  return { companies, error, loading, load };
}
export function CompanyPosts() {
  const {
      companies,
      error: companyError,
      loading: companyLoading,
      load: loadCompanies,
    } = useCompanies<CompanyChoice>("/posts/companies"),
    [posts, setPosts] = useState<CompanyPostView[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [notice, setNotice] = useState("");
  const load = async () => {
    try {
      setPosts(await centralRequest("member", "/posts"));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const perform = async (run: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError("");
    try {
      await run();
      setNotice(message);
      await Promise.all([load(), loadCompanies()]);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget,
      data = new FormData(form);
    void perform(
      () =>
        centralRequest("member", "/posts", {
          method: "POST",
          body: JSON.stringify({
            companyId: data.get("companyId"),
            title: data.get("title"),
            body: data.get("body"),
          }),
        }),
      "Your company update is published.",
    ).then((ok) => {
      if (ok) form.reset();
    });
  };
  const eligible = companies.filter((c) => c.canPublish);
  return (
    <section className="workspace-page">
      <div className="workspace-heading">
        <span className="workspace-eyebrow">COMPANY UPDATES</span>
        <h1>Posts</h1>
        <p>
          Progress and information from company developers and shareholders.
        </p>
      </div>
      {(error || companyError) && (
        <div role="alert" className="economy-alert">
          {error || companyError}
          <button onClick={() => void Promise.all([load(), loadCompanies()])}>
            Retry
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      <section className="workspace-card">
        <h2>Publish an update</h2>
        {companyLoading ? (
          <p>Checking your company publishing permissions…</p>
        ) : eligible.length ? (
          <form className="economy-form" onSubmit={submit}>
            <label>
              Company
              <select name="companyId" required>
                {eligible.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.ticker} · {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Title
              <input name="title" required maxLength={180} />
            </label>
            <label>
              Update
              <textarea name="body" required maxLength={10000} rows={5} />
            </label>
            <p>
              Publishing requires current company shares or the developer role.
              You can withdraw or delete your own posts later.
            </p>
            <button disabled={busy}>
              {busy ? "Publishing…" : "Publish update"}
            </button>
          </form>
        ) : (
          <p>
            Owning settled shares or developing a company gives you permission
            to publish updates about that company.
          </p>
        )}
      </section>
      {!loaded ? (
        <p>Loading posts…</p>
      ) : posts.length === 0 ? (
        <div className="workspace-state">
          <h2>No company updates yet</h2>
          <p>Published posts will appear here for all members.</p>
        </div>
      ) : (
        <div className="member-news-list">
          {posts.map((post) => (
            <article className="workspace-card company-post" key={post.id}>
              <div className="member-news-meta">
                <span>
                  {post.ticker} · {post.author_name}
                </span>
                <time>{new Date(post.created_at * 1000).toLocaleString()}</time>
                <span>{post.state}</span>
              </div>
              <h2>{post.title ?? "Deleted post"}</h2>
              {post.body && <p className="company-post-body">{post.body}</p>}
              {post.canRemove && (
                <div className="economy-actions">
                  {post.state === "published" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform(
                          () =>
                            centralRequest(
                              "member",
                              `/posts/${post.id}/withdraw`,
                              {
                                method: "POST",
                                body: JSON.stringify({ version: post.version }),
                              },
                            ),
                          "The post has been withdrawn.",
                        )
                      }
                    >
                      Withdraw
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      void perform(
                        () =>
                          centralRequest("member", `/posts/${post.id}/delete`, {
                            method: "POST",
                            body: JSON.stringify({ version: post.version }),
                          }),
                        "The post title and body have been deleted.",
                      )
                    }
                  >
                    Delete post
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
