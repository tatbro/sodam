const DEFAULT_STATE = {
  participants: [],
  tables: [],
  rotationIntervalMinutes: 15,
  timer: {
    status: "stopped",
    remainingSeconds: 15 * 60,
    updatedAt: null,
  },
};

function getConfig() {
  const token = process.env.GITHUB_TOKEN;
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  const path = process.env.GITHUB_STATE_PATH || "data/state.json";

  if (!token || !owner || !repo) {
    throw new Error("Missing GITHUB_TOKEN, GITHUB_OWNER, or GITHUB_REPO");
  }
  return { token, owner, repo, branch, path };
}

async function readStateFromGitHub(cfg) {
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURIComponent(
    cfg.path
  )}?ref=${encodeURIComponent(cfg.branch)}`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (res.status === 404) {
    return { state: structuredClone(DEFAULT_STATE), sha: null };
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub read failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const decoded = Buffer.from(data.content, "base64").toString("utf8");
  return {
    state: { ...structuredClone(DEFAULT_STATE), ...JSON.parse(decoded) },
    sha: data.sha,
  };
}

async function writeStateToGitHub(cfg, nextState, sha) {
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURIComponent(
    cfg.path
  )}`;
  const contentBase64 = Buffer.from(
    JSON.stringify(nextState, null, 2),
    "utf8"
  ).toString("base64");

  const body = {
    message: "chore: update sodam state",
    content: contentBase64,
    branch: cfg.branch,
    ...(sha ? { sha } : {}),
  };

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub write failed (${res.status}): ${errText}`);
  }
}

function jsonResponse(statusCode, payload) {
  return new Response(JSON.stringify(payload), {
    status: statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}

export default async (request) => {
  if (request.method === "OPTIONS") {
    return jsonResponse(204, {});
  }

  try {
    const cfg = getConfig();
    const { state, sha } = await readStateFromGitHub(cfg);

    if (request.method === "GET") {
      return jsonResponse(200, state);
    }

    if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
      const incoming = await request.json();
      const updated = {
        ...state,
        ...incoming,
        timer: incoming.timer ? { ...state.timer, ...incoming.timer } : state.timer,
      };
      await writeStateToGitHub(cfg, updated, sha);
      return jsonResponse(200, updated);
    }

    if (request.method === "DELETE") {
      const resetState = structuredClone(DEFAULT_STATE);
      await writeStateToGitHub(cfg, resetState, sha);
      return jsonResponse(200, resetState);
    }

    return jsonResponse(405, { error: "Method not allowed" });
  } catch (err) {
    return jsonResponse(500, { error: err.message || "Internal server error" });
  }
};
