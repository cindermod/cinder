import type { HTMLProps, ReactElement } from "react";

/**
 * One of Vencord's icons: 24 wide and high, in the colour of the text around it.
 * @example
 * <CopyIcon width={16} height={16} color="var(--text-muted)" />
 */
export type Icon = (props: HTMLProps) => ReactElement;

export const BackupRestoreIcon: Icon;
export const ClockIcon: Icon;
export const CloudDownloadIcon: Icon;
export const CloudIcon: Icon;
export const CloudUploadIcon: Icon;
export const CogWheel: Icon;
export const CopyIcon: Icon;
export const CopyIdIcon: Icon;
export const DeleteIcon: Icon;
export const DownArrow: Icon;
export const EyeIcon: Icon;
export const FolderIcon: Icon;
export const GithubIcon: Icon;
export const HistoryIcon: Icon;
export const ImageIcon: Icon;
export const ImageInvisible: Icon;
export const ImageVisible: Icon;
export const InfoIcon: Icon;
export const LinkIcon: Icon;
export const LogIcon: Icon;
export const MainSettingsIcon: Icon;
export const Microphone: Icon;
export const NoEntrySignIcon: Icon;
export const NotesIcon: Icon;
export const OpenExternalIcon: Icon;
export const OwnerCrownIcon: Icon;
export const PaintbrushIcon: Icon;
export const PatchHelperIcon: Icon;
export const PencilIcon: Icon;
export const PlaceholderIcon: Icon;
export const PluginsIcon: Icon;
export const PlusIcon: Icon;
export const ReplyIcon: Icon;
export const RestartIcon: Icon;
export const RightArrow: Icon;
export const SafetyIcon: Icon;
export const ScreenshareIcon: Icon;
export const SearchIcon: Icon;
export const StarFilled: Icon;
export const StarOutlined: Icon;
export const TopRightArrow: Icon;
export const UpArrowIcon: Icon;
export const UpdaterIcon: Icon;
export const UploadIcon: Icon;
export const VesktopSettingsIcon: Icon;
export const WebsiteIcon: Icon;

// ---- from Equicord ----

/** The sizes that Discord uses for its icons. */
export const DiscordIconSizes: { readonly xxs: 12; readonly xs: 16; readonly sm: 18; readonly md: 24; readonly lg: 32; readonly refresh_sm: 20; };
export const AtIcon: Icon;
export const AttachmentIcon: Icon;
export const BookCheckIcon: Icon;
export const BookmarkIcon: Icon;
export const CheckmarkLargeBoldIcon: Icon;
export const ChevronSmallDownIcon: Icon;
export const ChevronSmallLeftIcon: Icon;
export const ChevronSmallRightIcon: Icon;
export const ChevronSmallUpIcon: Icon;
export const ColorPaletteIcon: Icon;
export const DoubleCheckmarkIcon: Icon;
export const EyeSlashIcon: Icon;
export const FireIcon: Icon;
export const GifIcon: Icon;
export const HeadphonesIcon: Icon;
export const LogsIcon: Icon;
export const MagnifyingGlassIcon: Icon;
export const PinIcon: Icon;
export const QrCodeIcon: Icon;
export const RemixIcon: Icon;
export const ResetIcon: Icon;
export const RobotIcon: Icon;
export const ShieldIcon: Icon;
export const StickerIcon: Icon;
export const TextIcon: Icon;
export const TrashIcon: Icon;
export const UserIcon: Icon;
export const VideoIcon: Icon;
export const WarningIcon: Icon;
export const WindowTopOutlineIcon: Icon;
export const XLargeBoldIcon: Icon;
export const XSmallIcon: Icon;
