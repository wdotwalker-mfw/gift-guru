CREATE TABLE gift_photos (
  wishId INT NOT NULL,
  storageKey CHAR(36)
    CHARACTER SET ascii
    COLLATE ascii_bin NOT NULL,
  contentType VARCHAR(32) NOT NULL DEFAULT 'image/jpeg',
  width SMALLINT UNSIGNED NOT NULL,
  height SMALLINT UNSIGNED NOT NULL,
  byteSize INT UNSIGNED NOT NULL,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (wishId),

  UNIQUE KEY uq_gift_photos_storage_key (storageKey),

  CONSTRAINT fk_gift_photos_wish
    FOREIGN KEY (wishId)
    REFERENCES wishes (wishId)
    ON DELETE CASCADE

) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci;
