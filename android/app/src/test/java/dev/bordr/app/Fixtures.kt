package dev.bordr.app

/**
 * The shape `GET /api/agents` really answers with, cut to five agents on two
 * machines. It carries fields the phone ignores (`cwd`, `statusRows`, `compat`)
 * because the real answer does, and the parser must not trip on them.
 */
const val AGENTS_JSON = """
{
  "agents": [
    {
      "paneId": "w1:p2", "agent": "claude", "title": "fix flaky upload test", "status": "blocked",
      "cwd": "/home/dev/app", "seq": 41, "workspaceId": "w1", "workspaceLabel": "app", "tabId": "t1",
      "tabLabel": "uploads", "statusRows": ["opus · 41% context"],
      "picker": { "question": "Allow  edit to\n upload.test.ts?", "options": [{"index": 0, "label": "Yes"}], "multi": false }
    },
    {
      "paneId": "laptop/w3:p1", "agent": "codex", "title": "dev@laptop:~/site", "status": "blocked",
      "cwd": "/home/dev/site", "seq": 57, "machine": "laptop", "readScope": "laptop:main",
      "workspaceId": "w3", "workspaceLabel": "site", "tabId": "t4", "tabLabel": "", "picker": null
    },
    {
      "paneId": "w1:p5", "agent": "pi", "title": "write the release notes", "status": "done",
      "cwd": "/home/dev/app", "seq": 30, "workspaceId": "w1", "workspaceLabel": "app", "tabId": "t2", "tabLabel": ""
    },
    {
      "paneId": "w1:p6", "agent": "claude", "title": "explore the parser", "status": "done",
      "cwd": "/home/dev/app", "seq": 12, "workspaceId": "w1", "workspaceLabel": "app", "tabId": "t2",
      "tabLabel": "", "parentPaneId": "w1:p5"
    },
    {
      "paneId": "laptop/w3:p2", "agent": "claude", "title": "migrate the schema", "status": "working",
      "cwd": "/home/dev/site", "seq": 88, "machine": "laptop", "workspaceId": "w3", "workspaceLabel": "site",
      "tabId": "t4", "tabLabel": ""
    }
  ],
  "compat": { "level": "ok", "version": "0.9.5", "protocol": 3, "message": null }
}
"""
