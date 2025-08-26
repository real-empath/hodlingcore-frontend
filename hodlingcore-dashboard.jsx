import React, { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AlertCircle, Bolt, Blocks, DollarSign, Gauge, Globe, History, Link as LinkIcon, RefreshCw, Server, Users, Wifi } from "lucide-react";
import {
  LineChart,
  Line,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip as RTooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
} from "recharts";

// ----------------------
// ⚙️ Minimal Config
// ----------------------
// Point this to your Miningcore public API. Examples (adjust to your fork):
//   https://pool.example.com/api
//   http://localhost:4000/api
// If your endpoints differ, update the getEndpoint() mapping below.
const DEFAULT_API_BASE = (typeof window !== 'undefined' && (window as any).__POOL_API_BASE__) || 
  (import.meta as any)?.env?.VITE_POOL_API_BASE || 
  "/api";

// Optional: public websocket for live updates (pool stats / miners / blocks)
const DEFAULT_WS_URL = (typeof window !== 'undefined' && (window as any).__POOL_WS_URL__) || 
  (import.meta as any)?.env?.VITE_POOL_WS_URL || 
  ""; // e.g. wss://pool.example.com/ws

// ----------------------
// 🧠 Types (adjust to your API schema)
// ----------------------
interface PoolListItem { id: string; coin: { type: string; symbol: string; name: string }; enabled?: boolean }
interface PoolStats {
  poolId: string;
  poolHashrate: number; // H/s
  connectedMiners: number;
  workers: number;
  networkHashrate?: number; // H/s
  sharesPerSecond?: number;
  roundShares?: number;
  lastBlockFound?: string; // ISO
  lastBlockTime?: number; // seconds
  feePercent?: number;
}
interface NetworkStats {
  height: number;
  difficulty: number;
  lastBlockTime: string; // ISO
  reward: number; // coin units
  priceUsd?: number;
}
interface MinerSummary { address: string; hashrate: number; sharesPerSecond?: number; lastShare?: string }
interface BlockItem { height: number; hash: string; timestamp: string; status: "confirmed" | "pending" | "orphaned"; reward: number; effort?: number }
interface PaymentItem { txId: string; amount: number; timestamp: string; address?: string }

// ----------------------
// 🔗 Endpoint helpers — centralize your API mapping here
// ----------------------
function getEndpoint(kind: string, opts: Record<string, string | number> = {}, API_BASE = DEFAULT_API_BASE) {
  const { poolId = "default" } = opts;
  switch (kind) {
    case "pools":
      return `${API_BASE}/pools`;
    case "poolStats":
      return `${API_BASE}/pools/${poolId}/stats`;
    case "network":
      return `${API_BASE}/pools/${poolId}/network`;
    case "miners":
      return `${API_BASE}/pools/${poolId}/miners?page=1&pageSize=10&sort=hashrate:desc`;
    case "blocks":
      return `${API_BASE}/pools/${poolId}/blocks?page=1&pageSize=10`;
    case "payments":
      return `${API_BASE}/pools/${poolId}/payments?page=1&pageSize=10`;
    case "hashrateSeries":
      return `${API_BASE}/pools/${poolId}/metrics/hashrate?spanHours=24&interval=5m`;
    default:
      return API_BASE;
  }
}

// ----------------------
// 🧰 Utilities
// ----------------------
const fmtHashrate = (h: number | undefined) => {
  if (!h || h <= 0) return "0 H/s";
  const units = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s"];
  let i = 0; let v = h;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toFixed(2)} ${units[i]}`;
};
const fmtNumber = (n: number | undefined, d = 0) => n == null ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: d });
const timeAgo = (iso?: string) => {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24); return `${d}d ago`;
};

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { "cache-control": "no-store" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

// ----------------------
// 📡 Live WS (optional)
// ----------------------
function usePoolWebSocket(wsUrl: string, onMessage: (type: string, payload: any) => void) {
  const wsRef = useRef<WebSocket | null>(null);
  useEffect(() => {
    if (!wsUrl) return;
    let stopped = false;
    function connect() {
      if (stopped) return;
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;
        ws.addEventListener("message", (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            // Expect { type: "poolStats|miners|blocks|payments", data: ... }
            if (msg && msg.type) onMessage(msg.type, msg.data);
          } catch {}
        });
        ws.addEventListener("close", () => {
          if (!stopped) setTimeout(connect, 1500);
        });
      } catch {
        setTimeout(connect, 2000);
      }
    }
    connect();
    return () => { stopped = true; wsRef.current?.close(); };
  }, [wsUrl, onMessage]);
}

// ----------------------
// 🎯 Main Component
// ----------------------
export default function MiningPoolDashboard() {
  const [apiBase, setApiBase] = useState<string>(DEFAULT_API_BASE);
  const [wsUrl, setWsUrl] = useState<string>(DEFAULT_WS_URL);
  const [poolId, setPoolId] = useState<string>("default");

  const [pools, setPools] = useState<PoolListItem[] | null>(null);
  const [poolStats, setPoolStats] = useState<PoolStats | null>(null);
  const [network, setNetwork] = useState<NetworkStats | null>(null);
  const [miners, setMiners] = useState<MinerSummary[] | null>(null);
  const [blocks, setBlocks] = useState<BlockItem[] | null>(null);
  const [payments, setPayments] = useState<PaymentItem[] | null>(null);
  const [hashrateSeries, setHashrateSeries] = useState<any[] | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Initial load
  useEffect(() => {
    const ac = new AbortController();
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const poolsData = await fetchJson<PoolListItem[]>(getEndpoint("pools", {}, apiBase), ac.signal);
        setPools(poolsData);
        const currentPoolId = poolsData?.[0]?.id || "default";
        setPoolId(currentPoolId);

        const [stats, net, mnr, blks, pays, hs] = await Promise.all([
          fetchJson<PoolStats>(getEndpoint("poolStats", { poolId: currentPoolId }, apiBase), ac.signal),
          fetchJson<NetworkStats>(getEndpoint("network", { poolId: currentPoolId }, apiBase), ac.signal),
          fetchJson<MinerSummary[]>(getEndpoint("miners", { poolId: currentPoolId }, apiBase), ac.signal),
          fetchJson<BlockItem[]>(getEndpoint("blocks", { poolId: currentPoolId }, apiBase), ac.signal),
          fetchJson<PaymentItem[]>(getEndpoint("payments", { poolId: currentPoolId }, apiBase), ac.signal),
          fetchJson<any[]>(getEndpoint("hashrateSeries", { poolId: currentPoolId }, apiBase), ac.signal).catch(() => []),
        ]);
        setPoolStats(stats); setNetwork(net); setMiners(mnr); setBlocks(blks); setPayments(pays); setHashrateSeries(hs);
      } catch (e: any) {
        setError(e.message || "Failed to load");
      } finally {
        setLoading(false);
      }
    }
    load();
    return () => ac.abort();
  }, [apiBase]);

  // Live updates via WS (optional)
  usePoolWebSocket(wsUrl, (type, payload) => {
    if (type === "poolStats") setPoolStats(payload);
    else if (type === "network") setNetwork(payload);
    else if (type === "miners") setMiners(payload);
    else if (type === "blocks") setBlocks(payload);
    else if (type === "payments") setPayments(payload);
    else if (type === "hashrateSeries") setHashrateSeries(payload);
  });

  const coin = useMemo(() => pools?.find(p => p.id === poolId)?.coin, [pools, poolId]);

  return (
    <div className="min-h-screen w-full bg-gradient-to-b from-background to-muted/30 p-4 md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <Header 
          apiBase={apiBase} setApiBase={setApiBase}
          wsUrl={wsUrl} setWsUrl={setWsUrl}
          pools={pools} poolId={poolId} setPoolId={setPoolId}
        />

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-destructive">
            <AlertCircle className="h-5 w-5" />
            <span className="font-medium">{error}</span>
          </div>
        )}

        <OverviewGrid loading={loading} poolStats={poolStats} network={network} coin={coin} />

        <Card className="rounded-2xl shadow-sm">
          <CardContent className="p-6">
            <h3 className="mb-4 text-xl font-semibold">Pool Hashrate (24h)</h3>
            <div className="h-64">
              {loading ? <Skeleton className="h-64 w-full" /> : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={hashrateSeries || []} margin={{ left: 8, right: 8, top: 8, bottom: 8 }}>
                    <defs>
                      <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopOpacity={0.4}/>
                        <stop offset="95%" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                    <XAxis dataKey="t" tickFormatter={(t) => new Date(t).toLocaleTimeString()} minTickGap={32} />
                    <YAxis tickFormatter={(v) => fmtHashrate(v).replace(" ", "\n")} width={80} />
                    <RTooltip formatter={(v: any) => fmtHashrate(Number(v))} labelFormatter={(l) => new Date(l).toLocaleString()} />
                    <Area type="monotone" dataKey="hashrate" strokeWidth={2} fillOpacity={1} fill="url(#g1)" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </CardContent>
        </Card>

        <Tabs defaultValue="miners" className="w-full">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="miners">Top Miners</TabsTrigger>
            <TabsTrigger value="blocks">Recent Blocks</TabsTrigger>
            <TabsTrigger value="payments">Recent Payouts</TabsTrigger>
          </TabsList>
          <TabsContent value="miners">
            <DataCard title="Top Miners (last page)">
              {loading ? <TableSkeleton /> : <MinersTable miners={miners || []} />} 
            </DataCard>
          </TabsContent>
          <TabsContent value="blocks">
            <DataCard title="Recent Blocks">
              {loading ? <TableSkeleton /> : <BlocksTable blocks={blocks || []} symbol={coin?.symbol} />} 
            </DataCard>
          </TabsContent>
          <TabsContent value="payments">
            <DataCard title="Recent Payouts">
              {loading ? <TableSkeleton /> : <PaymentsTable payments={payments || []} symbol={coin?.symbol} />} 
            </DataCard>
          </TabsContent>
        </Tabs>

        <Footer />
      </div>
    </div>
  );
}

// ----------------------
// 🧩 UI Partials
// ----------------------
function Header({ apiBase, setApiBase, wsUrl, setWsUrl, pools, poolId, setPoolId }:{
  apiBase: string; setApiBase: (s: string) => void;
  wsUrl: string; setWsUrl: (s: string) => void;
  pools: PoolListItem[] | null;
  poolId: string; setPoolId: (s: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Mining Pool Dashboard</h1>
        <p className="text-muted-foreground">Fast, clean, and live — tailor-made for Miningcore forks.</p>
      </div>
      <div className="flex flex-col gap-2 md:flex-row md:items-center">
        <div className="flex items-center gap-2">
          <Input value={apiBase} onChange={(e) => setApiBase(e.target.value)} placeholder="API base (e.g. /api)" className="w-[260px]" />
          <TooltipProvider><Tooltip><TooltipTrigger asChild>
            <Badge variant="secondary" className="gap-1"><LinkIcon className="h-4 w-4"/>API</Badge>
          </TooltipTrigger><TooltipContent>Base URL for your public API</TooltipContent></Tooltip></TooltipProvider>
        </div>
        <div className="flex items-center gap-2">
          <Input value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} placeholder="WS URL (optional)" className="w-[260px]" />
          <TooltipProvider><Tooltip><TooltipTrigger asChild>
            <Badge variant="secondary" className="gap-1"><Wifi className="h-4 w-4"/>WS</Badge>
          </TooltipTrigger><TooltipContent>WebSocket for live updates</TooltipContent></Tooltip></TooltipProvider>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="h-9 rounded-xl border bg-background px-3 text-sm shadow-sm"
            value={poolId}
            onChange={(e) => setPoolId(e.target.value)}
          >
            {pools?.map(p => <option key={p.id} value={p.id}>{p.coin?.symbol || p.id}</option>) || <option>default</option>}
          </select>
          <Badge variant="outline" className="gap-1"><Server className="h-4 w-4"/>Pool</Badge>
        </div>
      </div>
    </div>
  );
}

function OverviewGrid({ loading, poolStats, network, coin }:{ loading: boolean; poolStats: PoolStats | null; network: NetworkStats | null; coin?: PoolListItem["coin"] }) {
  const items = [
    { label: "Pool Hashrate", value: fmtHashrate(poolStats?.poolHashrate), icon: Bolt },
    { label: "Miners Online", value: fmtNumber(poolStats?.connectedMiners), icon: Users },
    { label: "Workers", value: fmtNumber(poolStats?.workers), icon: Gauge },
    { label: "Network Height", value: fmtNumber(network?.height), icon: Globe },
    { label: "Difficulty", value: fmtNumber(network?.difficulty), icon: Blocks },
    { label: "Last Block", value: network?.lastBlockTime ? timeAgo(network.lastBlockTime) : "—", icon: History },
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((it, idx) => (
        <Card key={idx} className="rounded-2xl shadow-sm">
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{it.label}</p>
                {loading ? <Skeleton className="mt-2 h-6 w-32"/> : <p className="mt-1 text-2xl font-semibold">{it.value}</p>}
              </div>
              <it.icon className="h-6 w-6 opacity-70" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function DataCard({ title, children }:{ title: string; children: React.ReactNode }) {
  return (
    <Card className="rounded-2xl shadow-sm">
      <CardContent className="p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-xl font-semibold">{title}</h3>
          <Button size="sm" variant="ghost" className="gap-2"><RefreshCw className="h-4 w-4"/>Refresh</Button>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
    </div>
  );
}

function MinersTable({ miners }:{ miners: MinerSummary[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-4">Miner</th>
            <th className="py-2 pr-4">Hashrate</th>
            <th className="py-2 pr-4">Shares/s</th>
            <th className="py-2">Last Share</th>
          </tr>
        </thead>
        <tbody>
          {miners.length === 0 && (
            <tr><td className="py-3 text-muted-foreground" colSpan={4}>No miners yet.</td></tr>
          )}
          {miners.map(m => (
            <tr key={m.address} className="border-b/50">
              <td className="py-2 pr-4 font-mono"><a href={`#/miner/${m.address}`} className="underline-offset-2 hover:underline">{m.address.substring(0, 10)}…</a></td>
              <td className="py-2 pr-4">{fmtHashrate(m.hashrate)}</td>
              <td className="py-2 pr-4">{m.sharesPerSecond?.toFixed(2) ?? "—"}</td>
              <td className="py-2">{m.lastShare ? timeAgo(m.lastShare) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlocksTable({ blocks, symbol }:{ blocks: BlockItem[]; symbol?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-4">Height</th>
            <th className="py-2 pr-4">Status</th>
            <th className="py-2 pr-4">Reward</th>
            <th className="py-2 pr-4">Time</th>
            <th className="py-2">Hash</th>
          </tr>
        </thead>
        <tbody>
          {blocks.length === 0 && (
            <tr><td className="py-3 text-muted-foreground" colSpan={5}>No blocks yet.</td></tr>
          )}
          {blocks.map(b => (
            <tr key={b.hash} className="border-b/50">
              <td className="py-2 pr-4 font-mono">{b.height}</td>
              <td className="py-2 pr-4">
                <Badge variant={b.status === "confirmed" ? "default" : b.status === "pending" ? "secondary" : "destructive"}>{b.status}</Badge>
              </td>
              <td className="py-2 pr-4">{b.reward} {symbol || "COIN"}</td>
              <td className="py-2 pr-4">{timeAgo(b.timestamp)}</td>
              <td className="py-2 font-mono">{b.hash.substring(0, 12)}…</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PaymentsTable({ payments, symbol }:{ payments: PaymentItem[]; symbol?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-4">Tx</th>
            <th className="py-2 pr-4">Amount</th>
            <th className="py-2 pr-4">Time</th>
            <th className="py-2">Address</th>
          </tr>
        </thead>
        <tbody>
          {payments.length === 0 && (
            <tr><td className="py-3 text-muted-foreground" colSpan={4}>No payouts yet.</td></tr>
          )}
          {payments.map(p => (
            <tr key={p.txId} className="border-b/50">
              <td className="py-2 pr-4 font-mono"><a href={`#/tx/${p.txId}`} className="underline-offset-2 hover:underline">{p.txId.substring(0, 12)}…</a></td>
              <td className="py-2 pr-4">{p.amount} {symbol || "COIN"}</td>
              <td className="py-2 pr-4">{timeAgo(p.timestamp)}</td>
              <td className="py-2 font-mono">{p.address ? p.address.substring(0, 14) + "…" : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Footer(){
  return (
    <div className="py-6 text-center text-xs text-muted-foreground">
      <p className="leading-6">Built for speed: cached fetches, optional WebSocket live-updates, and lazy charts. Drop-in for any Miningcore-style API.</p>
      <p>Customize columns, pagination, and endpoints in <span className="font-mono">getEndpoint()</span>.</p>
    </div>
  );
}
