(function () {
    const validStatuses = new Set(['want', 'watched']);

    function escapeHTML(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[char]);
    }

    function readSavedMovies() {
        try {
            const value = JSON.parse(localStorage.getItem('savedMovies') || '{}');
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (error) {
            console.error('Không đọc được danh sách phim đã lưu:', error);
            return {};
        }
    }

    window.getMovieWatchStatus = function (slug) {
        const movie = readSavedMovies()[String(slug || '')];
        if (!movie || typeof movie !== 'object') return '';
        return validStatuses.has(movie.watchStatus) ? movie.watchStatus : 'want';
    };

    window.renderMovieStatusButtons = function (slug, movie) {
        const movieData = movie && typeof movie === 'object' ? movie : {};
        const encodedMovie = escapeHTML(JSON.stringify({
            name: movieData.name || '',
            thumb: movieData.thumb || '',
            year: movieData.year || '',
            epCurrent: movieData.epCurrent || '',
            epTotal: movieData.epTotal || '',
            tmdbId: movieData.tmdbId || '',
            mediaType: movieData.mediaType || ''
        }));
        const safeSlug = escapeHTML(slug);
        const currentStatus = window.getMovieWatchStatus(slug);

        return `
            <div class="movie-status-group" data-movie-status-group data-movie-slug="${safeSlug}" data-movie="${encodedMovie}">
                <button class="movie-status-button${currentStatus === 'want' ? ' active' : ''}" type="button" data-watch-status="want" aria-pressed="${currentStatus === 'want'}">＋ Muốn xem</button>
                <button class="movie-status-button${currentStatus === 'watched' ? ' active' : ''}" type="button" data-watch-status="watched" aria-pressed="${currentStatus === 'watched'}">✓ Đã xem</button>
            </div>
        `;
    };

    window.refreshMovieStatusButtons = function () {
        document.querySelectorAll('[data-movie-status-group]').forEach(group => {
            const currentStatus = window.getMovieWatchStatus(group.dataset.movieSlug);
            group.querySelectorAll('[data-watch-status]').forEach(button => {
                const active = button.dataset.watchStatus === currentStatus;
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
        });
    };

    function updateMovieStatus(slug, status, movieData) {
        const savedMovies = readSavedMovies();
        const existingMovie = savedMovies[slug] && typeof savedMovies[slug] === 'object'
            ? savedMovies[slug]
            : {};

        if (window.getMovieWatchStatus(slug) === status) {
            delete savedMovies[slug];
        } else {
            savedMovies[slug] = { ...existingMovie, ...movieData, watchStatus: status };
        }

        try {
            localStorage.setItem('savedMovies', JSON.stringify(savedMovies));
        } catch (error) {
            console.error('Không lưu được trạng thái phim:', error);
            throw error;
        }

        if (window.syncToCloud) {
            window.syncToCloud('savedMovies', savedMovies, [{ id: slug, deleted: !savedMovies[slug] }]);
        }
    }

    document.addEventListener('click', event => {
        const button = event.target instanceof Element
            ? event.target.closest('.movie-status-button')
            : null;
        if (!button) return;

        event.preventDefault();
        event.stopPropagation();

        const group = button.closest('[data-movie-status-group]');
        const slug = group && group.dataset.movieSlug;
        const status = button.dataset.watchStatus;
        if (!slug || !validStatuses.has(status)) return;

        try {
            updateMovieStatus(slug, status, JSON.parse(group.dataset.movie || '{}'));
            window.refreshMovieStatusButtons();
            if (typeof window.loadMovieList === 'function') window.loadMovieList();
        } catch (error) {
            alert('Không thể cập nhật danh sách phim. Hãy kiểm tra bộ nhớ trình duyệt rồi thử lại.');
        }
    }, true);
})();
