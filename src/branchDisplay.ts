import type { ArrowsPluginSettings } from "./settings";
export interface DisplayOptions {
	style: "shared" | "separate" | "arc" | null;
	side: "left" | "right" | null;
}
export function inspectorDisplay(host: HTMLElement, base: ArrowsPluginSettings) {
	const root = host?.closest?.("[data-ma-preview]") as HTMLElement | null;
	const style = root?.dataset?.maPreview;
	const side = root?.dataset?.maSide;
	const config: ArrowsPluginSettings = !style
		? base
		: {
				...base,
				sharedBranchRouting: style === "native" ? base.sharedBranchRouting : style === "shared",
				diagonalArrowStyle:
					style === "arc" ? "arc" : style === "native" && !side ? base.diagonalArrowStyle : "fluid"
			};
	return {
		config,
		type(original: string, multi: boolean, box: boolean) {
			if (!multi || box || !style) return original;
			if (style === "arc" || side === "right") return "diagonal";
			if (side === "left") return "margin";
			return original;
		}
	};
}
