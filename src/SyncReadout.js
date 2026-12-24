import { jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useState } from "react";
const ASK_MS = 10_000;
const seconds = (drift) => drift === null ? "—" : `${drift >= 0 ? "+" : "−"}${Math.abs(drift).toFixed(2)} s`;
/**
 * How far this picture and everyone else's are from the schedule (+ ahead, − behind), shown with
 * ?sync in the address. Others' numbers are what they last reported, every 20 seconds or so.
 */
export default function SyncReadout({ meter, rtt }) {
    const [mine, setMine] = useState(meter.current);
    const [viewers, setViewers] = useState([]);
    const [now, setNow] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setMine({ ...meter.current }), 500);
        return () => clearInterval(timer);
    }, [meter]);
    useEffect(() => {
        let stopped = false;
        const ask = () => fetch("/api/channel/sync", { cache: "no-store" })
            .then((res) => (res.ok ? res.json() : null))
            .then((body) => {
            if (stopped || !body)
                return;
            setViewers(body.viewers);
            setNow(body.now);
        })
            .catch(() => { });
        ask();
        const timer = setInterval(ask, ASK_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, []);
    return (_jsxs("div", { className: "tv-sync", role: "status", children: [_jsxs("div", { children: ["You ", seconds(mine.drift), " \u00B7 ", mine.rate.toFixed(2), "\u00D7 \u00B7 clock \u00B1", rtt === null ? "?" : Math.round(rtt / 2), " ms"] }), viewers
                .filter((v) => !v.mine)
                .map((v, i) => (_jsxs("div", { children: [v.name, " ", seconds(v.drift), " \u00B7 ", Math.max(0, Math.round((now - v.at) / 1000)), " s ago"] }, i)))] }));
}
