# Slack relay

This repository sends Slack messages for the private stocker production workflows. The caller sends only GitHub run and artifact IDs in the dispatch. Message content is downloaded from the private repository and sent directly to Slack. This public repository retains a short-lived encrypted acknowledgement for each message, with the key held in the private caller's session artifact. The worker suppresses its standard output and error streams. GitHub still records run status and step metadata.

Configure the GitHub App Client ID as APP_CLIENT_ID (Actions variable or secret) and its PEM as APP_PRIVATE_KEY (Actions secret). The app must be installed on powerpower2005/stocker with Actions read access for this workflow. Allow the same app to dispatch this repository's workflow with Actions write access.

Set these Actions secrets for the approved Slack destinations.

- SLACK_BOT_TOKEN
- SLACK_SECTOR_CHANNEL_ID
- SLACK_LOG_CHANNEL_ID
- SLACK_ERROR_CHANNEL_ID
- SLACK_CHART_SIGNAL_CHANNEL_ID
- SLACK_HISTORY_CHANNEL_ID (for closed sector tracking threads)
- SLACK_MOMENTUM_CHANNEL_ID (optional, for Korean stock momentum)

This repository owns the Slack routing configuration. Producers submit a sector, log, error, chart, history or momentum destination. A new parent message uses the [YYYY-MM-DD-Topic] title. Details go in its thread. When the producer supplies a recorded channel or thread timestamp, the worker checks the configured channel before using that reference.

Named routes accept Slack Block Kit headers (optional level 1–4), text sections, context text and dividers. A request with a separate title applies its blocks to the detail reply and displays the title as a parent header when it fits Slack's header limit. A request with blocks on the parent uses the dated title on the first line of its fallback text. The relay validates all blocks before posting and applies the configured route and receipt checks.

A batch can contain up to 10 messages for sector, history and log routes. The worker posts them in order and uploads an encrypted per-message receipt before advancing. It stops at the first failed or uncertain post. The encrypted final receipt identifies the attempted prefix. If the final receipt is missing, the caller can recover matching per-message receipts and hold the unconfirmed slots for reconciliation. HTTP 429 includes a valid `Retry-After` so the caller can resume after the limit expires.

For a sector index update, the worker checks that the existing index and its targets belong to the requested Slack thread. A permalink lookup or an edit that returns HTTP 429 or 5xx is retried once. The worker honors a valid Retry-After of up to 30 seconds and reports exhausted rate limits separately for lookups and edits.

Set the SLACK_RELAY_RUNNER Actions variable to an available runner label if this repository uses a designated runner. The default is GitHub-hosted Ubuntu.

Run Slack relay on main with both inputs blank to verify the app's source access, channel ID formats and Slack authentication. The Check Slack relay connection workflow in stocker verifies the request and receipt across both repositories. Its post_report option sends a connection result to the Slack operations channel and checks Slack's acknowledgement.
