import {
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateVideoDto {
  /** Video title. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title: string;

  /** Original file name with extension (e.g., my-video.mp4). */
  @IsString()
  @MinLength(1)
  fileName: string;

  /** MIME type of the video (e.g., video/mp4). */
  @IsString()
  @MinLength(1)
  mimeType: string;

  /** File size in bytes (up to 10GB). */
  @IsInt()
  @Min(1)
  fileSize: number;

  /** Optional description. */
  @IsOptional()
  @IsString()
  description?: string;
}
