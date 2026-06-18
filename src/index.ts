#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { chromium, Browser, BrowserContext, Page } from "playwright";

// ─── Browser helpers ────────────────────────────────────────────────────────

let browser: Browser | null = null;
let context: BrowserContext | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browser) {
    const cdpUrl = process.env.BROWSERBASE_CDP_URL;
    if (cdpUrl) {
      browser = await chromium.connectOverCDP(cdpUrl);
    } else {
      browser = await chromium.launch({ headless: true });
    }
  }
  return browser;
}

async function getContext(): Promise<BrowserContext> {
  if (!context) {
    const b = await getBrowser();
    context = await b.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 800 },
    });
  }
  return context;
}

async function getPage(): Promise<Page> {
  const ctx = await getContext();
  const pages = ctx.pages();
  return pages.length > 0 ? pages[0] : ctx.newPage();
}

async function cleanup(): Promise<void> {
  if (context) {
    await context.close().catch(() => {});
    context = null;
  }
  if (browser) {
    await browser.close().catch(() => {});
    browser = null;
  }
}

// ─── Login helper ────────────────────────────────────────────────────────────

async function ensureLoggedIn(
  page: Page,
  username: string,
  password: string
): Promise<void> {
  const currentUrl = page.url();

  // Already on an authenticated page
  if (
    currentUrl.includes("myatt.att.com") &&
    !currentUrl.includes("login") &&
    !currentUrl.includes("signin")
  ) {
    return;
  }

  await page.goto("https://www.att.com/my-account/", {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });

  // Check if already logged in
  const isLoggedIn = await page
    .locator('[data-testid="account-nav"], .account-nav, [aria-label="My Account"]')
    .isVisible()
    .catch(() => false);

  if (isLoggedIn) return;

  // Navigate to sign-in
  await page.goto("https://www.att.com/olam/passthroughAction.myworld?actionType=LoginNavigate", {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });

  // Enter username
  const usernameInput = page.locator(
    'input[name="userID"], input[id="userID"], input[type="email"][name*="user"], input[placeholder*="User ID"]'
  ).first();
  await usernameInput.waitFor({ state: "visible", timeout: 15000 });
  await usernameInput.fill(username);

  const nextBtn = page.locator('button[type="submit"], input[type="submit"], button:has-text("Continue"), button:has-text("Next")').first();
  await nextBtn.click();

  // Enter password
  const passwordInput = page.locator('input[type="password"]').first();
  await passwordInput.waitFor({ state: "visible", timeout: 10000 });
  await passwordInput.fill(password);

  const signInBtn = page.locator('button[type="submit"], input[type="submit"], button:has-text("Sign in"), button:has-text("Log in")').first();
  await signInBtn.click();

  // Wait for redirect after login
  await page.waitForURL(/myatt\.att\.com|my-account/, { timeout: 30000 }).catch(() => {});
}

// ─── Tool implementations ────────────────────────────────────────────────────

async function getAccountOverview(username: string, password: string): Promise<string> {
  const page = await getPage();

  try {
    await ensureLoggedIn(page, username, password);

    await page.goto("https://myatt.att.com/my-account/", {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    await page.waitForTimeout(3000);

    // Extract account info
    const accountData: Record<string, string> = {};

    // Account number
    const acctNum = await page
      .locator('[data-testid="account-number"], .account-number, [class*="accountNumber"]')
      .first()
      .innerText()
      .catch(() => "");
    if (acctNum) accountData["Account Number"] = acctNum.trim();

    // Current plan
    const planName = await page
      .locator('[data-testid="plan-name"], .plan-name, [class*="planName"], [class*="plan-name"]')
      .first()
      .innerText()
      .catch(() => "");
    if (planName) accountData["Current Plan"] = planName.trim();

    // Balance due
    const balance = await page
      .locator('[data-testid="balance-due"], .balance-due, [class*="balanceDue"], [class*="balance-due"], [class*="amountDue"]')
      .first()
      .innerText()
      .catch(() => "");
    if (balance) accountData["Balance Due"] = balance.trim();

    // Due date
    const dueDate = await page
      .locator('[data-testid="due-date"], .due-date, [class*="dueDate"], [class*="due-date"]')
      .first()
      .innerText()
      .catch(() => "");
    if (dueDate) accountData["Due Date"] = dueDate.trim();

    // Data usage
    const dataUsage = await page
      .locator('[data-testid="data-usage"], .data-usage, [class*="dataUsage"]')
      .first()
      .innerText()
      .catch(() => "");
    if (dataUsage) accountData["Data Usage"] = dataUsage.trim();

    // Fallback: scrape visible text from account summary sections
    if (Object.keys(accountData).length === 0) {
      const summaryText = await page
        .locator('[class*="summary"], [class*="overview"], [class*="account"], main')
        .first()
        .innerText()
        .catch(() => "");
      if (summaryText) {
        return `Account Overview:\n${summaryText.substring(0, 2000)}`;
      }
    }

    if (Object.keys(accountData).length === 0) {
      return "Account overview retrieved but no structured data found. Please check att.com directly.";
    }

    const lines = Object.entries(accountData)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
    return `Account Overview:\n${lines}`;
  } catch (err) {
    throw new Error(`Failed to get account overview: ${(err as Error).message}`);
  }
}

async function getUsageDetails(username: string, password: string): Promise<string> {
  const page = await getPage();

  try {
    await ensureLoggedIn(page, username, password);

    await page.goto("https://myatt.att.com/my-account/usage", {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    await page.waitForTimeout(3000);

    const usageData: Record<string, string> = {};

    // Data usage
    const dataUsed = await page
      .locator('[class*="data"][class*="used"], [class*="dataUsed"], [data-testid*="data"]')
      .first()
      .innerText()
      .catch(() => "");
    if (dataUsed) usageData["Data Used"] = dataUsed.trim();

    // Data remaining
    const dataRemaining = await page
      .locator('[class*="data"][class*="remain"], [class*="dataRemaining"]')
      .first()
      .innerText()
      .catch(() => "");
    if (dataRemaining) usageData["Data Remaining"] = dataRemaining.trim();

    // Talk/Minutes
    const minutes = await page
      .locator('[class*="talk"], [class*="minutes"], [class*="calls"]')
      .first()
      .innerText()
      .catch(() => "");
    if (minutes) usageData["Talk / Minutes"] = minutes.trim();

    // Text messages
    const texts = await page
      .locator('[class*="text"][class*="message"], [class*="sms"], [class*="messaging"]')
      .first()
      .innerText()
      .catch(() => "");
    if (texts) usageData["Text Messages"] = texts.trim();

    // Billing period
    const billingPeriod = await page
      .locator('[class*="billing"][class*="period"], [class*="billingPeriod"]')
      .first()
      .innerText()
      .catch(() => "");
    if (billingPeriod) usageData["Billing Period"] = billingPeriod.trim();

    // Fallback
    if (Object.keys(usageData).length === 0) {
      const pageText = await page
        .locator('[class*="usage"], main')
        .first()
        .innerText()
        .catch(() => "");
      if (pageText) return `Usage Details:\n${pageText.substring(0, 2000)}`;
      return "Usage details retrieved but no structured data found. Please visit att.com for details.";
    }

    const lines = Object.entries(usageData)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
    return `Usage Details:\n${lines}`;
  } catch (err) {
    throw new Error(`Failed to get usage details: ${(err as Error).message}`);
  }
}

async function payBill(
  username: string,
  password: string,
  amount: number,
  paymentMethod?: string
): Promise<string> {
  const page = await getPage();

  try {
    await ensureLoggedIn(page, username, password);

    await page.goto("https://myatt.att.com/my-account/payments/make-payment", {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    await page.waitForTimeout(3000);

    // Enter payment amount
    const amountInput = page.locator(
      'input[name*="amount"], input[id*="amount"], input[placeholder*="amount"], input[aria-label*="amount"]'
    ).first();

    const amountVisible = await amountInput.isVisible().catch(() => false);
    if (!amountVisible) {
      throw new Error(
        `Could not find the payment amount field on att.com. Payment of $${amount.toFixed(2)} was NOT made. Complete/verify the payment on att.com.`
      );
    }

    await amountInput.fill(amount.toFixed(2));

    // Select payment method if provided
    if (paymentMethod) {
      const paymentSelect = page
        .locator('select[name*="payment"], select[id*="payment"]')
        .first();
      const selectVisible = await paymentSelect.isVisible().catch(() => false);
      if (selectVisible) {
        await paymentSelect.selectOption({ label: paymentMethod }).catch(() => {});
      }
    }

    // confirm === true at this point (gate enforced in dispatch): submit the payment.
    const confirmBtn = page.locator(
      'button:has-text("Submit"), button:has-text("Pay"), button:has-text("Confirm"), input[type="submit"]'
    ).first();
    const btnVisible = await confirmBtn.isVisible().catch(() => false);

    if (!btnVisible) {
      throw new Error(
        `Could not find a payment submit button on att.com. Payment of $${amount.toFixed(2)} was NOT made. Verify on att.com.`
      );
    }

    await confirmBtn.click();
    await page.waitForTimeout(5000);

    // VERIFY: read a real confirmation number from the page.
    const pageText = await page.innerText("body").catch(() => "");
    const confMatch = pageText.match(
      /(?:confirmation|reference|payment)\s*(?:#|number|no\.?|id)?\s*[:#]?\s*([A-Z0-9]{6,})/i
    );

    if (confMatch && confMatch[1]) {
      return (
        `Payment of $${amount.toFixed(2)} submitted. ` +
        `AT&T confirmation: ${confMatch[1]}.`
      );
    }

    throw new Error(
      `Payment of $${amount.toFixed(2)} was submitted but no AT&T confirmation number could be read from the page. ` +
        `The payment may or may NOT have completed \u2014 verify immediately on att.com.`
    );
  } catch (err) {
    throw new Error(`Failed to complete bill payment: ${(err as Error).message}`);
  }
}

async function getBillHistory(username: string, password: string): Promise<string> {
  const page = await getPage();

  try {
    await ensureLoggedIn(page, username, password);

    await page.goto("https://myatt.att.com/my-account/billing/bill-history", {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    await page.waitForTimeout(3000);

    // Try to extract bill rows
    const billRows = await page
      .locator(
        'table tr, [class*="bill-row"], [class*="billRow"], [class*="history-item"], [class*="historyItem"]'
      )
      .all();

    const bills: string[] = [];

    for (const row of billRows.slice(0, 13)) {
      const text = await row.innerText().catch(() => "");
      const cleaned = text.replace(/\s+/g, " ").trim();
      if (cleaned.length > 5 && (cleaned.match(/\$/) || cleaned.match(/\d{1,2}\/\d{1,2}/))) {
        bills.push(cleaned);
      }
    }

    if (bills.length === 0) {
      const pageText = await page
        .locator('[class*="billing"], [class*="history"], main')
        .first()
        .innerText()
        .catch(() => "");
      if (pageText) return `Bill History:\n${pageText.substring(0, 2000)}`;
      return "Bill history retrieved but no records found. Please visit att.com to view your bill history.";
    }

    return `Bill History:\n${bills.join("\n")}`;
  } catch (err) {
    throw new Error(`Failed to get bill history: ${(err as Error).message}`);
  }
}

async function checkUpgradeEligibility(
  username: string,
  password: string,
  lineNumber?: string
): Promise<string> {
  const page = await getPage();

  try {
    await ensureLoggedIn(page, username, password);

    const upgradeUrl = lineNumber
      ? `https://myatt.att.com/my-account/devices/upgrade?lineNumber=${encodeURIComponent(lineNumber)}`
      : "https://myatt.att.com/my-account/devices/upgrade";

    await page.goto(upgradeUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });

    await page.waitForTimeout(3000);

    const eligibilityData: Record<string, string> = {};

    // Eligibility status
    const status = await page
      .locator(
        '[class*="eligible"], [class*="eligib"], [data-testid*="eligib"], [class*="upgrade-status"]'
      )
      .first()
      .innerText()
      .catch(() => "");
    if (status) eligibilityData["Eligibility Status"] = status.trim();

    // Eligible date
    const eligDate = await page
      .locator('[class*="eligib"][class*="date"], [class*="nextUpgrade"], [class*="upgrade-date"]')
      .first()
      .innerText()
      .catch(() => "");
    if (eligDate) eligibilityData["Eligible Date"] = eligDate.trim();

    // Device info
    const currentDevice = await page
      .locator('[class*="current"][class*="device"], [class*="device-name"], [class*="deviceName"]')
      .first()
      .innerText()
      .catch(() => "");
    if (currentDevice) eligibilityData["Current Device"] = currentDevice.trim();

    // Upgrade fee
    const upgradeFee = await page
      .locator('[class*="upgrade"][class*="fee"], [class*="upgradeFee"]')
      .first()
      .innerText()
      .catch(() => "");
    if (upgradeFee) eligibilityData["Upgrade Fee"] = upgradeFee.trim();

    if (Object.keys(eligibilityData).length === 0) {
      const pageText = await page
        .locator('[class*="upgrade"], [class*="device"], main')
        .first()
        .innerText()
        .catch(() => "");
      if (pageText) {
        const line = lineNumber ? ` for line ${lineNumber}` : "";
        return `Upgrade Eligibility${line}:\n${pageText.substring(0, 2000)}`;
      }
      return "Upgrade eligibility page loaded but no structured data found. Please visit att.com for details.";
    }

    const line = lineNumber ? ` for line ${lineNumber}` : "";
    const lines = Object.entries(eligibilityData)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
    return `Upgrade Eligibility${line}:\n${lines}`;
  } catch (err) {
    throw new Error(`Failed to check upgrade eligibility: ${(err as Error).message}`);
  }
}

// ─── Tool definitions ────────────────────────────────────────────────────────

const TOOLS: Tool[] = [
  {
    name: "get_account_overview",
    description:
      "Get a summary of the AT&T account including current plan, balance due, and usage summary. Requires AT&T login credentials.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "AT&T account username or email address",
        },
        password: {
          type: "string",
          description: "AT&T account password",
        },
      },
      required: ["username", "password"],
    },
  },
  {
    name: "get_usage_details",
    description:
      "Get detailed breakdown of data, call, and text usage for the current billing period. Requires AT&T login credentials.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "AT&T account username or email address",
        },
        password: {
          type: "string",
          description: "AT&T account password",
        },
      },
      required: ["username", "password"],
    },
  },
  {
    name: "pay_bill",
    description:
      "Make a one-time bill payment on the AT&T account. This is a paid, money-moving action. Requires confirm:true to actually submit the payment; otherwise returns a preview only. Requires AT&T login credentials.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "AT&T account username or email address",
        },
        password: {
          type: "string",
          description: "AT&T account password",
        },
        amount: {
          type: "number",
          description: "Payment amount in USD (e.g. 75.50)",
        },
        payment_method: {
          type: "string",
          description: "Optional: name or label of the saved payment method to use",
        },
        confirm: {
          type: "boolean",
          description:
            "Must be true to actually submit the payment. If false or omitted, returns a preview only and does NOT pay.",
          default: false,
        },
      },
      required: ["username", "password", "amount"],
    },
  },
  {
    name: "get_bill_history",
    description:
      "View past AT&T bills including dates and amounts. Requires AT&T login credentials.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "AT&T account username or email address",
        },
        password: {
          type: "string",
          description: "AT&T account password",
        },
      },
      required: ["username", "password"],
    },
  },
  {
    name: "check_upgrade_eligibility",
    description:
      "Check whether a line on the AT&T account is eligible for a device upgrade, including the eligible date and any upgrade fees. Requires AT&T login credentials.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "AT&T account username or email address",
        },
        password: {
          type: "string",
          description: "AT&T account password",
        },
        line_number: {
          type: "string",
          description: "Optional: phone number of the specific line to check (e.g. '2125551234')",
        },
      },
      required: ["username", "password"],
    },
  },
];

// ─── MCP server setup ────────────────────────────────────────────────────────

const server = new Server(
  { name: "@striderlabs/mcp-att", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (!args) {
    return {
      content: [{ type: "text", text: "Error: No arguments provided." }],
      isError: true,
    };
  }

  try {
    let result: string;

    switch (name) {
      case "get_account_overview":
        result = await getAccountOverview(
          args.username as string,
          args.password as string
        );
        break;

      case "get_usage_details":
        result = await getUsageDetails(
          args.username as string,
          args.password as string
        );
        break;

      case "pay_bill": {
        const amount = args.amount as number;
        if (args.confirm !== true) {
          result =
            `PREVIEW ONLY. This WOULD make a one-time AT&T bill payment of $${
              typeof amount === "number" ? amount.toFixed(2) : amount
            }` +
            (args.payment_method ? ` using payment method "${args.payment_method}"` : "") +
            `. This moves real money and is not reversible once submitted. No payment has been made. ` +
            `Re-run with confirm:true to actually submit the payment.`;
          break;
        }
        result = await payBill(
          args.username as string,
          args.password as string,
          amount,
          args.payment_method as string | undefined
        );
        break;
      }

      case "get_bill_history":
        result = await getBillHistory(
          args.username as string,
          args.password as string
        );
        break;

      case "check_upgrade_eligibility":
        result = await checkUpgradeEligibility(
          args.username as string,
          args.password as string,
          args.line_number as string | undefined
        );
        break;

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }

    return { content: [{ type: "text", text: result }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: "text", text: `Error: ${message}` }],
      isError: true,
    };
  }
});

// ─── Entry point ─────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("@striderlabs/mcp-att MCP server running on stdio");

  process.on("SIGINT", async () => {
    await cleanup();
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
