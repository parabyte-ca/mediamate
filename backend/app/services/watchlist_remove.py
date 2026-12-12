"""Deleting a watchlist item for good, with everything that hangs off it."""
from ..models import Download, MusicAlbum, WatchlistEpisode, WatchlistFollower, WatchlistItem


def remove_item(db, item: WatchlistItem) -> None:
    """Delete an item for everyone. Downloaded files and download history stay. The caller commits.

    SQLite doesn't enforce ON DELETE CASCADE here (foreign keys are off), so child rows are
    cleared explicitly: left behind, a new item that reuses this id would inherit them.
    """
    db.query(WatchlistEpisode).filter(WatchlistEpisode.watchlist_id == item.id).delete(synchronize_session=False)
    db.query(WatchlistFollower).filter(WatchlistFollower.watchlist_id == item.id).delete(synchronize_session=False)
    album_ids = [a.id for a in db.query(MusicAlbum.id).filter(MusicAlbum.watchlist_id == item.id)]
    if album_ids:
        db.query(Download).filter(Download.music_album_id.in_(album_ids)).update(
            {Download.music_album_id: None}, synchronize_session=False)
        db.query(MusicAlbum).filter(MusicAlbum.watchlist_id == item.id).delete(synchronize_session=False)
    db.delete(item)
