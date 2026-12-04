import { useTokens, type Style } from "../../theme";
import { Icons, withStroke, type IconData } from "../icons";
import { useInk } from "./text";

const TEXT_ONLY = ["lh", "em", "weight", "family", "mono", "textAlign", "textCase", "italic", "nowrap", "lineHeight", "tracking", "underline", "strike", "truncate", "maxLines", "selectable", "placeholderColor"] as const;

const TEXT_ONLY_SET = new Set<string>(TEXT_ONLY);

export type IconProps = Omit<Style, "size" | "color" | "opacity"> & { size?: number | string; strokeWidth?: number | string; color?: string; className?: string; title?: string; opacity?: number; id?: string; spin?: number; "aria-hidden"?: boolean | "true" | "false"; focusable?: string | boolean };
export type IconComponent = ((props: IconProps) => React.JSX.Element) & { displayName?: string; icon: IconData };

/** desktop-ui's icon component for one catalog icon: `size`, `strokeWidth`, tinted with `color` or the surrounding text colour; other props lay it out as a Rune box. */
export function iconComponent(icon: IconData, name: string): IconComponent {
  const C = (({ size = 24, strokeWidth, color, className: _className, "aria-hidden": _hidden, focusable: _focusable, ...box }: IconProps) => {
    const t = useTokens();
    const ink = useInk();
    const width = strokeWidth === undefined ? undefined : Number(strokeWidth);
    const data = width === undefined || width === 2 ? icon : withStroke(icon, width);
    let rest: Record<string, unknown> | undefined;
    for (const k in box) {
      if (!TEXT_ONLY_SET.has(k)) {
        rest ??= {};
        rest[k] = box[k as keyof typeof box];
      }
    }
    const resolvedColor = color ?? (icon.color as string | undefined) ?? ink ?? t.c.foreground;
    if (!rest) {
      return <icon svg={data.body} name={data.name} view={data.view} size={Number(size)} color={resolvedColor} />;
    }
    return <icon {...rest} svg={data.body} name={data.name} view={data.view} size={Number(size)} color={resolvedColor} />;
  }) as IconComponent;
  C.displayName = name;
  C.icon = icon;
  return C;
}

const S = Icons.stella;
export const X = iconComponent(S.X, "X");
export const Check = iconComponent(S.Check, "Check");
export const Plus = iconComponent(S.Plus, "Plus");
export const Minus = iconComponent(S.Minus, "Minus");
export const MoreHorizontal = iconComponent(S.MoreHorizontal, "MoreHorizontal");
export const MoreVertical = iconComponent(S.MoreVertical, "MoreVertical");
export const Reply = iconComponent(S.Reply, "Reply");
export const Search = iconComponent(S.Search, "Search");
export const LoaderCircle = iconComponent(S.LoaderCircle, "LoaderCircle");
export const Circle = iconComponent(S.Circle, "Circle");
export const CircleDot = iconComponent(S.CircleDot, "CircleDot");
export const Record = iconComponent(S.Record, "Record");
export const AlertCircle = iconComponent(S.AlertCircle, "AlertCircle");
export const CheckCircle2 = iconComponent(S.CheckCircle2, "CheckCircle2");
export const ChevronDown = iconComponent(S.ChevronDown, "ChevronDown");
export const ChevronLeft = iconComponent(S.ChevronLeft, "ChevronLeft");
export const ChevronRight = iconComponent(S.ChevronRight, "ChevronRight");
export const ArrowUp = iconComponent(S.ArrowUp, "ArrowUp");
export const ArrowLeft = iconComponent(S.ArrowLeft, "ArrowLeft");
export const ArrowRight = iconComponent(S.ArrowRight, "ArrowRight");
export const Maximize2 = iconComponent(S.Maximize2, "Maximize2");
export const Link = iconComponent(S.Link, "Link");
export const Share = iconComponent(S.Share, "Share");
export const ExternalLink = iconComponent(S.ExternalLink, "ExternalLink");
export const Bell = iconComponent(S.Bell, "Bell");
export const Mail = iconComponent(S.Mail, "Mail");
export const RefreshCw = iconComponent(S.RefreshCw, "RefreshCw");
export const RotateCcw = iconComponent(S.RotateCcw, "RotateCcw");
export const History = iconComponent(S.History, "History");
export const House = iconComponent(S.House, "House");
export const Download = iconComponent(S.Download, "Download");
export const LogIn = iconComponent(S.LogIn, "LogIn");
export const LogOut = iconComponent(S.LogOut, "LogOut");
export const MessageSquare = iconComponent(S.MessageSquare, "MessageSquare");
export const Eye = iconComponent(S.Eye, "Eye");
export const Smartphone = iconComponent(S.Smartphone, "Smartphone");
export const Play = iconComponent(S.Play, "Play");
export const Pause = iconComponent(S.Pause, "Pause");
export const Square = iconComponent(S.Square, "Square");
export const Mic = iconComponent(S.Mic, "Mic");
export const AudioLines = iconComponent(S.AudioLines, "AudioLines");
export const Volume2 = iconComponent(S.Volume2, "Volume2");
export const Music = iconComponent(S.Music, "Music");
export const Camera = iconComponent(S.Camera, "Camera");
export const Image = iconComponent(S.Image, "Image");
export const Film = iconComponent(S.Film, "Film");
export const Video = iconComponent(S.Video, "Video");
export const Crop = iconComponent(S.Crop, "Crop");
export const File = iconComponent(S.File, "File");
export const FileText = iconComponent(S.FileText, "FileText");
export const FileSpreadsheet = iconComponent(S.FileSpreadsheet, "FileSpreadsheet");
export const Folder = iconComponent(S.Folder, "Folder");
export const FolderOpen = iconComponent(S.FolderOpen, "FolderOpen");
export const Copy = iconComponent(S.Copy, "Copy");
export const ClipboardList = iconComponent(S.ClipboardList, "ClipboardList");
export const ClipboardPaste = iconComponent(S.ClipboardPaste, "ClipboardPaste");
export const TextQuote = iconComponent(S.TextQuote, "TextQuote");
export const Archive = iconComponent(S.Archive, "Archive");
export const Code = iconComponent(S.Code, "Code");
export const Presentation = iconComponent(S.Presentation, "Presentation");
export const CreditCard = iconComponent(S.CreditCard, "CreditCard");
export const User = iconComponent(S.User, "User");
export const Pencil = iconComponent(S.Pencil, "Pencil");
export const Trash2 = iconComponent(S.Trash2, "Trash2");
export const Paperclip = iconComponent(S.Paperclip, "Paperclip");
export const KeyRound = iconComponent(S.KeyRound, "KeyRound");
export const Lock = iconComponent(S.Lock, "Lock");
export const Keyboard = iconComponent(S.Keyboard, "Keyboard");
export const Wand2 = iconComponent(S.Wand2, "Wand2");
export const SlidersHorizontal = iconComponent(S.SlidersHorizontal, "SlidersHorizontal");
export const Settings = iconComponent(S.Settings, "Settings");
export const PanelRight = iconComponent(S.PanelRight, "PanelRight");
export const AppWindowMac = iconComponent(S.AppWindowMac, "AppWindowMac");
export const LayoutList = iconComponent(S.LayoutList, "LayoutList");
export const Clock = iconComponent(S.Clock, "Clock");
export const Sparkles = iconComponent(S.Sparkles, "Sparkles");
export const Star = iconComponent(S.Star, "Star");
export const Lightbulb = iconComponent(S.Lightbulb, "Lightbulb");
export const Monitor = iconComponent(S.Monitor, "Monitor");
export const CloudIcon = iconComponent(S.CloudIcon, "CloudIcon");
export const Globe = iconComponent(S.Globe, "Globe");
export const Box = iconComponent(S.Box, "Box");
export const Plug = iconComponent(S.Plug, "Plug");
export const CircleQuestionMark = iconComponent(S.CircleQuestionMark, "CircleQuestionMark");
export const Palette = iconComponent(S.Palette, "Palette");
