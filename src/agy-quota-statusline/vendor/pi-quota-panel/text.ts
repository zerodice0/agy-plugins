/**
 * 외부에서 온 문자열(브리지 레이블·오류, 세션 경로, 모델·도구 이름, 사용자 메모)을 터미널 한 줄에 안전하게 보이도록 다듬음.
 * 이스케이프 시퀀스(CSI·OSC 등)는 통째로 지우고, 줄바꿈·탭은 공백 하나로, 나머지 제어 문자와 방향 제어 문자는 지움.
 * 한글·이모지(ZWJ 포함)와 일반 공백 하나는 그대로 둠. 표시용이므로 식별 키에는 쓰지 않음
 */
const ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|[PX^_][^\u001b\u009c]*(?:\u001b\\|\u009c)?|[@-Z\\-_])|\u009b[0-?]*[ -/]*[@-~]|\u009d[^\u0007\u009c]*(?:\u0007|\u009c)?/g;
const BREAKS = /[\t\n\r\v\f\u0085\u2028\u2029]+/g;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function oneLine(s: string): string {
	return s.replace(ESCAPE, "").replace(BREAKS, " ").replace(CONTROLS, "").trim();
}
